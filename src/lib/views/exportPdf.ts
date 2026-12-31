import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import * as path from 'node:path'
import { pathToFileURL } from 'node:url'
import { chromium } from 'playwright'
import { browserBinary } from '#lib/browser/mcp/browserDriver.ts'
import { NoBrowserError } from '#lib/browser/persistentContext.ts'
import type { DeckTheme } from '../../web/client/views/kit/context.ts'
import { escapeInlineScript } from './compile.ts'
import type { DeckEdits } from './deckEdits.ts'
import type { ResolvedSlideTheme } from './themes.ts'

export interface ExportViewPdfOptions {
  runtimeJs: string
  runtimeCss: string
  compiled: string
  data: Record<string, unknown>
  photos: Record<string, { src: string; alt?: string }>
  deckEdits?: DeckEdits
  theme?: DeckTheme
  themes?: ResolvedSlideTheme[]
  defaultTheme?: string | null
  sharedState?: Record<string, unknown>
  colorScheme?: 'light' | 'dark'
}

function escapeStyleBody(css: string): string {
  return css.replace(/<\/style/gi, '<\\/style')
}

export function buildPrintHtml(options: ExportViewPdfOptions): string {
  const csp =
    "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src blob: data:; font-src data:; connect-src 'none'; form-action 'none'; base-uri 'none';"
  const initJson = escapeInlineScript(
    JSON.stringify({
      colorScheme: options.colorScheme ?? 'light',
      data: options.data ?? {},
      photos: options.photos ?? {},
      ...(options.deckEdits && { deckEdits: options.deckEdits }),
      renderMode: 'print',
      ...(options.theme && { deckTheme: options.theme }),
      ...(options.themes?.length && { themes: options.themes }),
      ...(options.defaultTheme && { defaultTheme: options.defaultTheme }),
      ...(options.sharedState && { sharedState: options.sharedState }),
    }),
  )
  return `<!doctype html>
<html lang="en" data-mantine-color-scheme="${options.colorScheme ?? 'light'}">
  <head>
    <meta charset="UTF-8" />
    <meta http-equiv="Content-Security-Policy" content="${csp}" />
    <meta name="viewport" content="width=1280, initial-scale=1.0" />
    <style>${escapeStyleBody(options.runtimeCss)}</style>
  </head>
  <body data-sky-view-mode="print">
    <div id="root"></div>
    <script>globalThis.__SKY_VIEW_PRINT_INIT__ = ${initJson};</script>
    <script>${escapeInlineScript(options.runtimeJs)}</script>
    <script>${escapeInlineScript(options.compiled)}</script>
  </body>
</html>`
}

/**
 * Renders a compiled `@sky/view` SlideDeck (or view) into a crisp vector 16:9 multi-page PDF
 * using Sky's local Chromium binary under the same zero-egress CSP as live iframe previews.
 */
export async function exportViewPdf(options: ExportViewPdfOptions): Promise<Buffer> {
  const executablePath = await browserBinary()
  if (!executablePath) throw new NoBrowserError()

  const dir = await mkdtemp(path.join(tmpdir(), 'sky-slides-pdf-'))
  const browser = await chromium.launch({ headless: true, executablePath })
  try {
    const pagePath = path.join(dir, 'deck.html')
    await writeFile(pagePath, buildPrintHtml(options), 'utf8')
    const context = await browser.newContext({ viewport: { width: 1280, height: 720 }, deviceScaleFactor: 2 })
    const page = await context.newPage()
    await page.goto(pathToFileURL(pagePath).href, { waitUntil: 'load' })
    await page
      .waitForFunction(() => document.documentElement.dataset.skyPrintReady === 'true', undefined, { timeout: 3000 })
      .catch(() => {})
    await page.evaluate(async () => {
      await document.fonts?.ready
      await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))
    })
    const pdf = await page.pdf({
      width: '1280px',
      height: '720px',
      margin: { top: '0px', right: '0px', bottom: '0px', left: '0px' },
      printBackground: true,
      preferCSSPageSize: true,
    })
    return Buffer.from(pdf)
  } finally {
    await browser.close()
    await rm(dir, { recursive: true, force: true })
  }
}
