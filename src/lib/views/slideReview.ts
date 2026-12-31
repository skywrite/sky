import { createHash } from 'node:crypto'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import * as path from 'node:path'
import { pathToFileURL } from 'node:url'
import { generateText, Output } from 'ai'
import { chromium } from 'playwright'
import { z } from 'zod'
import { browserBinary } from '#lib/browser/mcp/browserDriver.ts'
import { NoBrowserError } from '#lib/browser/persistentContext.ts'
import { aiModelForTask } from '#shared/ai/models.ts'
import { runWithUsageSource } from '#shared/ai/usageLog.ts'
import { readPromptFile } from '#shared/prompts/load.ts'
import { parsePromptFile } from '#shared/prompts/parse.ts'
import { buildPrintHtml, type ExportViewPdfOptions } from './exportPdf.ts'

/** Parallel vision calls during deck review — matches the concurrency tuned for slide reviews. */
export const SLIDE_REVIEW_CONCURRENCY = 6

/** Cap on changed slides sent to vision review in a single `render_view` call. */
export const MAX_REVIEWED_SLIDES = 40

/** Shared deadline for rendering and reviewing a deck so `render_view` stays bounded. */
export const SLIDE_REVIEW_BUDGET_MS = 60_000

const MAX_PASS_CACHE_ENTRIES = 256
const PROMPT_FILE = new URL('./prompts/slide-review.prompt.md', import.meta.url).pathname

export const SlideVisualAssessment = z.object({
  firstFocus: z.string().trim().min(1).max(300),
  takeaway: z.string().trim().min(1).max(400),
  verdict: z.enum(['pass', 'revise', 'redesign']),
  reason: z.string().trim().min(1).max(500),
  change: z.string().trim().max(500),
})
export type SlideVisualAssessment = z.infer<typeof SlideVisualAssessment>

export type SlideVisualVerdict = SlideVisualAssessment | { verdict: 'unreviewed'; reason: string }

export interface RenderedSlideCapture {
  /** 1-based slide number in display order. */
  slide: number
  title?: string
  kicker?: string
  /** SHA-256 fingerprint of the rendered slide DOM and computed theme surface. */
  hash: string
  /** Deterministic DOM layout/media issues detected in Chromium (0 tokens). */
  domIssues: string[]
  /** 1280×720 PNG screenshot when captured for vision review; omitted for cached passing slides. */
  png?: Uint8Array
}

export interface RenderedDeckForReview {
  slides: RenderedSlideCapture[]
  runtimeError?: string
}

export interface SlideReviewFinding {
  /** 1-based slide number. */
  slide: number
  title?: string
  kicker?: string
  verdict: 'revise' | 'redesign' | 'unreviewed'
  domIssues: string[]
  firstFocus?: string
  takeaway?: string
  reason: string
  change?: string
}

export interface DeckReviewReport {
  status: 'passed' | 'issues' | 'skipped'
  slideCount: number
  reviewed: number
  cached: number
  unreviewed?: number
  issues?: SlideReviewFinding[]
  reason?: string
}

export type SlideVisualModel = (
  png: Uint8Array,
  instruction: string,
  abortSignal: AbortSignal,
) => Promise<SlideVisualAssessment>

export type SlideDeckRenderer = (
  options: ExportViewPdfOptions & {
    shouldScreenshot?: (slide: { slide: number; hash: string; domIssues: string[] }) => boolean
    abortSignal?: AbortSignal
  },
) => Promise<RenderedDeckForReview>

/** LRU set of passing `(cacheScope, slideHash)` keys so follow-up tweaks only re-review changed slides. */
const passingSlideCache = new Set<string>()

function cacheKeyOf(scope: string, hash: string): string {
  return `${scope}:${hash}`
}

function isSlideCachedPass(scope: string, hash: string): boolean {
  const key = cacheKeyOf(scope, hash)
  if (!passingSlideCache.has(key)) return false
  // Refresh LRU recency.
  passingSlideCache.delete(key)
  passingSlideCache.add(key)
  return true
}

function rememberSlidePass(scope: string, hash: string): void {
  const key = cacheKeyOf(scope, hash)
  passingSlideCache.delete(key)
  while (passingSlideCache.size >= MAX_PASS_CACHE_ENTRIES) {
    const oldest = passingSlideCache.values().next().value
    if (!oldest) break
    passingSlideCache.delete(oldest)
  }
  passingSlideCache.add(key)
}

export function clearSlideReviewCache(): void {
  passingSlideCache.clear()
}

async function mapConcurrent<T, R>(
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

function combineSignals(budgetMs: number, caller?: AbortSignal): AbortSignal {
  const timer = AbortSignal.timeout(budgetMs)
  return caller ? AbortSignal.any([caller, timer]) : timer
}

function whenAborted(signal: AbortSignal): Promise<never> {
  return new Promise((_, reject) => {
    const give = () => reject(signal.reason instanceof Error ? signal.reason : new Error('Slide review timed out.'))
    if (signal.aborted) give()
    else signal.addEventListener('abort', give, { once: true })
  })
}

async function loadReviewPrompt(): Promise<string> {
  const raw = await readPromptFile(PROMPT_FILE)
  return parsePromptFile(raw, PROMPT_FILE).body.trim()
}

/** Default blind vision reviewer using Sky's configurable `slide-review` AI task profile. */
export const defaultSlideVisualModel: SlideVisualModel = async (png, instruction, abortSignal) =>
  runWithUsageSource('views:slide-review', async () => {
    const model = aiModelForTask('slide-review')
    const { output } = await generateText({
      ...model,
      maxRetries: 0,
      abortSignal,
      system: instruction,
      messages: [{ role: 'user', content: [{ type: 'file', data: png, mediaType: 'image/png' }] }],
      output: Output.object({ schema: SlideVisualAssessment }),
    })
    return output
  })

/**
 * Render a compiled `@sky/view` SlideDeck once in local headless Chromium (`1280×720`) to run
 * deterministic DOM geometry/media checks on every slide and capture PNG screenshots for any slide
 * that needs blind visual review.
 */
export const renderSlidesForReview: SlideDeckRenderer = async (options) => {
  options.abortSignal?.throwIfAborted()
  const executablePath = await browserBinary()
  if (!executablePath) throw new NoBrowserError()

  const dir = await mkdtemp(path.join(tmpdir(), 'sky-slides-review-'))
  const browser = await chromium.launch({ headless: true, executablePath })
  try {
    const pagePath = path.join(dir, 'deck.html')
    await writeFile(pagePath, buildPrintHtml(options), 'utf8')
    const context = await browser.newContext({ viewport: { width: 1280, height: 720 }, deviceScaleFactor: 1 })
    const page = await context.newPage()
    await page.goto(pathToFileURL(pagePath).href, { waitUntil: 'load' })
    await page
      .waitForFunction(() => document.documentElement.dataset.skyPrintReady === 'true', undefined, { timeout: 4000 })
      .catch(() => {})
    await page.evaluate(async () => {
      await document.fonts?.ready
      const imgs = Array.from(document.querySelectorAll('img'))
      await Promise.all(
        imgs.map((img) =>
          img.complete
            ? img.decode?.().catch(() => undefined)
            : new Promise<void>((resolve) => {
                img.addEventListener('load', () => resolve(), { once: true })
                img.addEventListener('error', () => resolve(), { once: true })
              }),
        ),
      )
      await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))
    })

    const inspected = await page.evaluate(() => {
      const errorEl = document.querySelector('.sky-vk-error')
      if (errorEl) {
        return { runtimeError: (errorEl.textContent ?? 'View failed to render.').trim(), slides: [] }
      }

      const stages = Array.from(document.querySelectorAll<HTMLElement>('.sky-slide-print-page > .sky-slide-stage'))
      const slides = stages.map((stage, idx) => {
        const issues: string[] = []
        const addIssue = (msg: string) => {
          if (issues.length < 6 && !issues.includes(msg)) issues.push(msg)
        }
        const stageRect = stage.getBoundingClientRect()
        const titleEl = stage.querySelector('.sky-slide-headline, .sky-slide-hero-title')
        const kickerEl = stage.querySelector('.sky-slide-kicker')
        const title = titleEl?.textContent?.trim() || undefined
        const kicker = kickerEl?.textContent?.trim() || undefined

        // 1. Missing media placeholders or broken <img> elements.
        for (const missing of Array.from(stage.querySelectorAll('.sky-slide-media-missing'))) {
          addIssue(`Missing image placeholder: ${(missing.textContent ?? 'not attached').trim()}`)
        }
        for (const img of Array.from(stage.querySelectorAll('img'))) {
          if (!img.complete || img.naturalWidth === 0) {
            const label = img.alt?.trim() ? ` "${img.alt.trim()}"` : ''
            addIssue(`Broken image${label} failed to load`)
          }
        }

        // 2. Overflow / clipping on slide layout containers (skipping .sky-slide-stage itself because
        //    decorative .sky-slide-ambient uses inset: -20%).
        const layoutContainers = Array.from(
          stage.querySelectorAll<HTMLElement>(
            '.sky-slide-body, .sky-slide-content-fill, .sky-slide-cover, .sky-slide-split, .sky-slide-split-left, .sky-slide-split-right, .sky-slide-decision-body',
          ),
        )
        for (const box of layoutContainers) {
          if (box.clientHeight > 0 && box.scrollHeight > box.clientHeight + 8) {
            addIssue(
              `Slide content overflows vertically by ${Math.round(box.scrollHeight - box.clientHeight)}px and is clipped`,
            )
            break
          }
          if (box.clientWidth > 0 && box.scrollWidth > box.clientWidth + 8) {
            addIssue(
              `Slide content overflows horizontally by ${Math.round(box.scrollWidth - box.clientWidth)}px and is clipped`,
            )
            break
          }
        }

        // 3. Collect visible text boxes (HTML leaf text nodes + SVG <text>) to check clipping and text collisions.
        type TextBox = {
          text: string
          left: number
          right: number
          top: number
          bottom: number
          width: number
          height: number
        }
        const textBoxes: TextBox[] = []
        const isHidden = (el: Element | null): boolean => {
          let cur: Element | null = el
          while (cur && cur !== stage) {
            if (cur.getAttribute('aria-hidden') === 'true') return true
            if (cur.tagName === 'defs' || cur.tagName === 'clipPath' || cur.tagName === 'mask') return true
            const style = getComputedStyle(cur)
            if (style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity) === 0) return true
            cur = cur.parentElement
          }
          return false
        }

        const walker = document.createTreeWalker(stage, NodeFilter.SHOW_TEXT)
        let node = walker.nextNode()
        while (node) {
          const text = (node.textContent ?? '').replace(/\s+/g, ' ').trim()
          const parent = node.parentElement
          if (text && parent && !parent.closest('svg') && !isHidden(parent)) {
            const range = document.createRange()
            range.selectNodeContents(node)
            const rect = range.getBoundingClientRect()
            if (rect.width > 1 && rect.height > 1) {
              textBoxes.push({
                text: text.slice(0, 48),
                left: rect.left,
                right: rect.right,
                top: rect.top,
                bottom: rect.bottom,
                width: rect.width,
                height: rect.height,
              })
            }
          }
          node = walker.nextNode()
        }

        for (const svgText of Array.from(stage.querySelectorAll('svg text'))) {
          const text = (svgText.textContent ?? '').replace(/\s+/g, ' ').trim()
          if (!text || isHidden(svgText)) continue
          const rect = svgText.getBoundingClientRect()
          if (rect.width > 1 && rect.height > 1) {
            textBoxes.push({
              text: text.slice(0, 48),
              left: rect.left,
              right: rect.right,
              top: rect.top,
              bottom: rect.bottom,
              width: rect.width,
              height: rect.height,
            })
          }
        }

        // Check text clipped outside stage bounds.
        for (const tb of textBoxes) {
          const clippedEdges: string[] = []
          if (tb.left < stageRect.left - 6) clippedEdges.push('left')
          if (tb.right > stageRect.right + 6) clippedEdges.push('right')
          if (tb.top < stageRect.top - 6) clippedEdges.push('top')
          if (tb.bottom > stageRect.bottom + 6) clippedEdges.push('bottom')
          if (clippedEdges.length > 0) {
            addIssue(`Text "${tb.text}" is clipped past the ${clippedEdges.join('/')} slide edge`)
          }
        }

        // Check clear text-on-text overlaps.
        for (let i = 0; i < textBoxes.length; i++) {
          const a = textBoxes[i]!
          for (let j = i + 1; j < textBoxes.length; j++) {
            const b = textBoxes[j]!
            const ox = Math.min(a.right, b.right) - Math.max(a.left, b.left)
            const oy = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top)
            if (ox <= 6 || oy <= 6) continue
            const minArea = Math.min(a.width * a.height, b.width * b.height)
            if (minArea > 0 && (ox * oy) / minArea > 0.18) {
              addIssue(`Overlapping text: "${a.text}" collides with "${b.text}"`)
            }
          }
        }

        const cs = getComputedStyle(stage)
        const fingerprint = [
          stage.className,
          stage.getAttribute('data-mantine-color-scheme') ?? '',
          cs.backgroundColor,
          cs.backgroundImage,
          cs.color,
          cs.fontFamily,
          stage.outerHTML,
        ].join('\n')

        return {
          slide: idx + 1,
          title,
          kicker,
          domIssues: issues,
          fingerprint,
        }
      })

      return { runtimeError: undefined as string | undefined, slides }
    })

    if (inspected.runtimeError) {
      return { slides: [], runtimeError: inspected.runtimeError }
    }

    const stageLocators = page.locator('.sky-slide-print-page > .sky-slide-stage')
    const captures: RenderedSlideCapture[] = []
    for (let i = 0; i < inspected.slides.length; i++) {
      options.abortSignal?.throwIfAborted()
      const item = inspected.slides[i]!
      const hash = createHash('sha256').update(item.fingerprint).digest('hex')
      const wantPng = options.shouldScreenshot
        ? options.shouldScreenshot({ slide: item.slide, hash, domIssues: item.domIssues })
        : true
      let png: Uint8Array | undefined
      if (wantPng) {
        const buf = await stageLocators.nth(i).screenshot({ type: 'png', animations: 'disabled' })
        png = new Uint8Array(buf)
      }
      captures.push({
        slide: item.slide,
        ...(item.title && { title: item.title }),
        ...(item.kicker && { kicker: item.kicker }),
        hash,
        domIssues: item.domIssues,
        ...(png && { png }),
      })
    }

    return { slides: captures }
  } finally {
    await browser.close()
    await rm(dir, { recursive: true, force: true })
  }
}

export interface ReviewSlideDeckOptions extends ExportViewPdfOptions {
  /** Stable deck identifier (typically the saved slug) used to scope the passing-slide cache. */
  cacheScope?: string
  /** Optional progress callback for streaming status lines to Sky Chat. */
  onProgress?: (text: string) => void
  /** Caller cancellation signal (e.g. Stop button in Chat). */
  abortSignal?: AbortSignal
  /** Overall deadline in ms across Chromium capture and parallel vision calls. */
  budgetMs?: number
  /** Test seam: override the Playwright deck renderer. */
  renderer?: SlideDeckRenderer
  /** Test seam: override the blind vision model call. */
  visualModel?: SlideVisualModel
  /** Test seam: override the loaded review prompt body. */
  prompt?: string
}

/**
 * Run Sky Slides' local visual self-check loop:
 * 1. Render all slides once in local headless Chromium (`1280×720`) and run free DOM geometry checks.
 * 2. Skip unchanged slides that already passed visual review cleanly.
 * 3. Run parallel blind 5-second visual review on new/changed slides under a strict budget.
 * 4. Return only actionable findings (or `{ status: 'passed' }`) to the calling chat model.
 */
export async function reviewSlideDeck(options: ReviewSlideDeckOptions): Promise<DeckReviewReport> {
  const scope = options.cacheScope ?? 'inline'
  const signal = combineSignals(options.budgetMs ?? SLIDE_REVIEW_BUDGET_MS, options.abortSignal)
  const deadline = whenAborted(signal)
  deadline.catch(() => undefined)
  const renderer = options.renderer ?? renderSlidesForReview
  const visualModel = options.visualModel ?? defaultSlideVisualModel

  let rendered: RenderedDeckForReview
  try {
    options.onProgress?.('Rendering slides for visual check…')
    let screenshotCount = 0
    rendered = await Promise.race([
      renderer({
        ...options,
        abortSignal: signal,
        shouldScreenshot: ({ hash, domIssues }) => {
          if (domIssues.length === 0 && isSlideCachedPass(scope, hash)) return false
          if (screenshotCount >= MAX_REVIEWED_SLIDES) return false
          screenshotCount++
          return true
        },
      }),
      deadline,
    ])
  } catch (err) {
    if (err instanceof NoBrowserError) {
      return {
        status: 'skipped',
        slideCount: 0,
        reviewed: 0,
        cached: 0,
        reason: 'Local Chromium browser is not available for visual slide review.',
      }
    }
    return {
      status: 'skipped',
      slideCount: 0,
      reviewed: 0,
      cached: 0,
      reason: err instanceof Error ? err.message : 'Could not render slides for visual review.',
    }
  }

  if (rendered.runtimeError) {
    return {
      status: 'issues',
      slideCount: 0,
      reviewed: 0,
      cached: 0,
      issues: [
        {
          slide: 1,
          verdict: 'redesign',
          domIssues: [rendered.runtimeError],
          reason: `Slide deck failed at runtime: ${rendered.runtimeError}`,
          change: 'Fix the React runtime error in the deck TSX and re-render.',
        },
      ],
    }
  }

  const total = rendered.slides.length
  if (total === 0) {
    return { status: 'skipped', slideCount: 0, reviewed: 0, cached: 0, reason: 'No slides rendered.' }
  }

  const toInspect: RenderedSlideCapture[] = []
  let cachedCount = 0
  const overflowIssues: SlideReviewFinding[] = []

  for (const slide of rendered.slides) {
    if (slide.domIssues.length === 0 && isSlideCachedPass(scope, slide.hash)) {
      cachedCount++
      continue
    }
    if (toInspect.length < MAX_REVIEWED_SLIDES && slide.png) {
      toInspect.push(slide)
    } else if (slide.domIssues.length > 0) {
      overflowIssues.push({
        slide: slide.slide,
        ...(slide.title && { title: slide.title }),
        ...(slide.kicker && { kicker: slide.kicker }),
        verdict: 'revise',
        domIssues: slide.domIssues,
        reason: slide.domIssues.join('; '),
        change: 'Fix the layout clipping, overlap, or missing media on this slide.',
      })
    }
  }

  if (toInspect.length === 0 && overflowIssues.length === 0) {
    options.onProgress?.(`Checked ${total} slide${total === 1 ? '' : 's'} — all clear (${cachedCount} unchanged)`)
    return { status: 'passed', slideCount: total, reviewed: 0, cached: cachedCount }
  }

  let prompt: string
  try {
    prompt = options.prompt ?? (await loadReviewPrompt())
  } catch (err) {
    return {
      status: 'skipped',
      slideCount: total,
      reviewed: 0,
      cached: cachedCount,
      reason: err instanceof Error ? err.message : 'Could not load slide review prompt.',
    }
  }

  if (toInspect.length > 0) {
    const label =
      cachedCount > 0
        ? `Reviewing ${toInspect.length} changed slide${toInspect.length === 1 ? '' : 's'} (${cachedCount} unchanged)…`
        : `Reviewing ${toInspect.length} slide${toInspect.length === 1 ? '' : 's'} visually…`
    options.onProgress?.(label)
  }

  const verdicts = await mapConcurrent(
    toInspect,
    SLIDE_REVIEW_CONCURRENCY,
    async (slide): Promise<SlideVisualVerdict> => {
      try {
        signal.throwIfAborted()
        const result = await Promise.race([visualModel(slide.png!, prompt, signal), deadline])
        if (result.verdict !== 'pass' && !result.change.trim()) {
          return { ...result, change: result.reason }
        }
        return result
      } catch (err) {
        return {
          verdict: 'unreviewed',
          reason: signal.aborted
            ? 'Visual review ran out of time before checking this slide.'
            : err instanceof Error
              ? err.message
              : 'Visual review was unavailable for this slide.',
        }
      }
    },
  )

  const issues: SlideReviewFinding[] = [...overflowIssues]
  let reviewedCount = 0
  let unreviewedCount = 0

  for (let i = 0; i < toInspect.length; i++) {
    const slide = toInspect[i]!
    const verdict = verdicts[i]!
    if (verdict.verdict === 'unreviewed') {
      unreviewedCount++
      if (slide.domIssues.length > 0) {
        issues.push({
          slide: slide.slide,
          ...(slide.title && { title: slide.title }),
          ...(slide.kicker && { kicker: slide.kicker }),
          verdict: 'revise',
          domIssues: slide.domIssues,
          reason: slide.domIssues.join('; '),
          change: 'Fix the layout clipping, overlap, or missing media detected on this slide.',
        })
      }
      continue
    }

    reviewedCount++
    if (verdict.verdict === 'pass' && slide.domIssues.length === 0) {
      rememberSlidePass(scope, slide.hash)
      continue
    }

    issues.push({
      slide: slide.slide,
      ...(slide.title && { title: slide.title }),
      ...(slide.kicker && { kicker: slide.kicker }),
      verdict: verdict.verdict === 'pass' ? 'revise' : verdict.verdict,
      domIssues: slide.domIssues,
      firstFocus: verdict.firstFocus,
      takeaway: verdict.takeaway,
      reason: verdict.verdict === 'pass' && slide.domIssues.length > 0 ? slide.domIssues.join('; ') : verdict.reason,
      change:
        verdict.change.trim() ||
        (slide.domIssues.length > 0
          ? 'Fix the layout clipping, overlap, or missing media detected on this slide.'
          : ''),
    })
  }

  issues.sort((a, b) => a.slide - b.slide)

  if (issues.length === 0) {
    options.onProgress?.(`Checked ${total} slide${total === 1 ? '' : 's'} — all clear`)
    return {
      status: 'passed',
      slideCount: total,
      reviewed: reviewedCount,
      cached: cachedCount,
      ...(unreviewedCount > 0 && { unreviewed: unreviewedCount }),
    }
  }

  const nums = issues.map((issue) => issue.slide).join(', ')
  options.onProgress?.(
    `Checked ${total} slide${total === 1 ? '' : 's'} — ${issues.length} need${issues.length === 1 ? 's' : ''} attention (slide${issues.length === 1 ? '' : 's'} ${nums})`,
  )

  return {
    status: 'issues',
    slideCount: total,
    reviewed: reviewedCount,
    cached: cachedCount,
    ...(unreviewedCount > 0 && { unreviewed: unreviewedCount }),
    issues,
  }
}
