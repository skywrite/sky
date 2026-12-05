import { generateText } from 'ai'
import { fetchThumbnailPng, getSlideThumbnail } from '#lib/google/mod.ts'
import type { GoogleClient } from '#lib/google/mod.ts'
import type { ResolvedModel } from '#shared/ai/models.ts'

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

/** One slide's review after a write: what the reviewer saw, or why it could not look. */
export type SlideReview = { slideObjectId: string; critique: string } | { slideObjectId: string; notReviewed: string }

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
 * Look at the slides a write just changed, a few at a time, within one time
 * budget. A slide that cannot be looked at — Google no longer has it, the
 * reviewer failed, the budget ran out — says why and leaves the other
 * reviews standing. Nothing here may read as the write's failure: it has
 * already landed.
 */
export async function reviewSlidesAfterWrite(options: {
  client: GoogleClient
  model: ResolvedModel
  presentationId: string
  slideObjectIds: readonly string[]
  instruction: string
  budgetMs?: number
}): Promise<SlideReview[]> {
  const outOfTime = AbortSignal.timeout(options.budgetMs ?? SLIDE_REVIEW_BUDGET_MS)
  const gaveWay = whenAborted(outOfTime)
  // Reviews that finish first leave this promise unobserved; keep its rejection quiet.
  gaveWay.catch(() => undefined)
  return mapConcurrent(options.slideObjectIds, SLIDE_REVIEW_CONCURRENCY, async (slideObjectId) => {
    try {
      const look = reviewSlide({ ...options, slideObjectId, abortSignal: outOfTime })
      // The slower of the two keeps running detached; keep its rejection quiet too.
      look.catch(() => undefined)
      return { slideObjectId, critique: await Promise.race([look, gaveWay]) }
    } catch (err) {
      const why = outOfTime.aborted
        ? 'the reviews ran out of time before this slide was looked at'
        : err instanceof Error
          ? err.message
          : String(err)
      return {
        slideObjectId,
        notReviewed: `${why} — the write itself applied; look at this slide with inspect_slide_visually and do not resend the batch`,
      }
    }
  })
}
