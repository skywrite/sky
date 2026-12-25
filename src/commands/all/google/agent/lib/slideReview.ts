import { generateText } from 'ai'
import { fetchThumbnailPng, getSlideThumbnail } from '#lib/google/mod.ts'
import type { GoogleClient } from '#lib/google/mod.ts'
import type { ResolvedModel } from '#shared/ai/models.ts'
import { type CreativeReview, reviewCreative } from './creativeReview.ts'

/**
 * How many slides are rendered and reviewed at the same time. Measured on
 * the mission's own profile (2026-12-02): six reviews sent together all
 * answered in under six seconds; of ten sent together, two or three took 25
 * to 57 seconds, longer than reviewing them one after another.
 */
export const SLIDE_REVIEW_CONCURRENCY = 6

/** The most slides one write may ask to have reviewed. */
export const MAX_REVIEWED_SLIDES = 40

/**
 * How long the reviews after one write may take in all. The write and its
 * reviews answer as one tool call, so they must finish inside the tool
 * timer: a call that timed out with its write already landed would invite
 * the agent to send the write again.
 */
export const SLIDE_REVIEW_BUDGET_MS = 120_000

type LayoutReview = { critique: string } | { notReviewed: string }
export type SlideReview = { slideObjectId: string; creative: CreativeReview } & LayoutReview

/** Run `work` over `items` a few at a time, keeping the results in input order. */
export async function mapConcurrent<T, R>(
  items: readonly T[],
  limit: number,
  work: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length)
  let next = 0
  await Promise.all(
    Array.from({ length: Math.min(Math.max(1, limit), items.length) }, async () => {
      while (next < items.length) {
        const index = next++
        results[index] = await work(items[index]!, index)
      }
    }),
  )
  return results
}

/** Why a write's `inspect` list cannot be used, in the agent's terms; null when it can. */
export function inspectListProblem(inspect: unknown): string | null {
  if (inspect === undefined) return null
  if (!Array.isArray(inspect) || inspect.some((id) => typeof id !== 'string' || !id.trim())) {
    return 'inspect must be a list of slide objectIds'
  }
  if (new Set(inspect).size > MAX_REVIEWED_SLIDES) {
    return `inspect names too many slides (${new Set(inspect).size} > ${MAX_REVIEWED_SLIDES}) — review the rest with a second batch`
  }
  return null
}

/** One slide as the PNG Google renders for it. */
export async function renderSlide(
  client: GoogleClient,
  presentationId: string,
  slideObjectId: string,
): Promise<Uint8Array> {
  const thumbnail = await getSlideThumbnail(client, presentationId, slideObjectId)
  return fetchThumbnailPng(thumbnail.contentUrl)
}

/** Show one rendered slide to the mission's model, in a fresh context, and return what it says. */
export async function reviewSlide(options: {
  client: GoogleClient
  model: ResolvedModel
  presentationId: string
  slideObjectId: string
  instruction: string
  abortSignal?: AbortSignal
}): Promise<string> {
  const png = await renderSlide(options.client, options.presentationId, options.slideObjectId)
  return reviewImage(png, options)
}

async function reviewImage(
  png: Uint8Array,
  options: { model: ResolvedModel; instruction: string; abortSignal?: AbortSignal },
): Promise<string> {
  const { text } = await generateText({
    ...options.model,
    abortSignal: options.abortSignal,
    messages: [
      {
        role: 'user',
        content: [
          { type: 'file', data: png, mediaType: 'image/png' },
          { type: 'text', text: options.instruction },
        ],
      },
    ],
  })
  return text.trim()
}

/** Rejects when the signal fires, so a look that hangs anywhere still gives way to the budget. */
function whenAborted(signal: AbortSignal): Promise<never> {
  return new Promise((_, reject) => {
    const give = () => reject(signal.reason instanceof Error ? signal.reason : new Error('aborted'))
    if (signal.aborted) give()
    else signal.addEventListener('abort', give, { once: true })
  })
}

/**
 * One render serves two independent reviewers. Split the six slots between them so a slow
 * creative review cannot hold up unrelated layout checks. Both queues share the write's deadline.
 */
export async function assessSlides(options: {
  client: GoogleClient
  model: ResolvedModel
  presentationId: string
  slideObjectIds: readonly string[]
  instruction: string
  creativePrompt: string
  afterWrite: boolean
  budgetMs?: number
}): Promise<SlideReview[]> {
  const signal = AbortSignal.timeout(options.budgetMs ?? SLIDE_REVIEW_BUDGET_MS)
  const deadline = whenAborted(signal)
  deadline.catch(() => undefined)
  const slides = options.slideObjectIds.map((id) => {
    let png: Promise<Uint8Array> | undefined
    return async <T>(inspect: (bytes: Uint8Array) => Promise<T>): Promise<T> => {
      signal.throwIfAborted()
      png ??= renderSlide(options.client, options.presentationId, id)
      const bytes = await Promise.race([png, deadline])
      signal.throwIfAborted()
      return Promise.race([inspect(bytes), deadline])
    }
  })
  const layoutSlots = Math.ceil(SLIDE_REVIEW_CONCURRENCY / 2)
  const [layouts, designs] = await Promise.all([
    mapConcurrent(slides, layoutSlots, async (look): Promise<LayoutReview> => {
      try {
        const critique = await look((png) => reviewImage(png, { ...options, abortSignal: signal }))
        return { critique }
      } catch (err) {
        const why = signal.aborted
          ? 'the reviews ran out of time before this slide was looked at'
          : err instanceof Error
            ? err.message
            : String(err)
        const recovery = options.afterWrite
          ? ' — the write itself applied; look at this slide with inspect_slide_visually and do not resend the batch'
          : ''
        return { notReviewed: why + recovery }
      }
    }),
    mapConcurrent(slides, SLIDE_REVIEW_CONCURRENCY - layoutSlots, async (look): Promise<CreativeReview> => {
      try {
        return await look((png) => reviewCreative(options.model, png, options.creativePrompt, signal))
      } catch {
        return {
          verdict: 'unreviewed',
          reason: signal.aborted
            ? 'The creative review ran out of time. Inspect the slide again.'
            : 'The slide image or creative assessment was unavailable. Inspect the slide again.',
        }
      }
    }),
  ])
  return options.slideObjectIds.map((slideObjectId, index) => ({
    slideObjectId,
    ...layouts[index]!,
    creative: designs[index]!,
  }))
}
