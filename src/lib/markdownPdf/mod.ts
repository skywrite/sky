/**
 * Markdown to a styled PDF: the one renderer behind `sky markdown:pdf`, its chat tool, and the web app's Export PDF.
 * Pictures load from URLs, file paths, and paths relative to the markdown file. A PDF never replaces an existing file.
 */
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import * as path from 'node:path'
import { pathToFileURL } from 'node:url'
import { Marked } from 'marked'
import { chromium } from 'playwright'
import { DIR_OUTPUT } from '#config'
import { browserBinary } from '#lib/browser/mcp/browserDriver.ts'
import { NoBrowserError } from '#lib/browser/persistentContext.ts'
import {
  slackEmojiExtension,
  type SlackEmojiStore,
  type SlackEmojiToken,
  standardEmojiResolver,
} from '#lib/emoji/mod.ts'
import { readTextFile } from '#shared/fs/mod.ts'
import splitYamlMarkdown from '#shared/models/Markdown/util/splitYamlMarkdown.ts'

export const MARKDOWN_PDF_THEMES = ['github', 'gothic', 'newsprint', 'night', 'pixyll', 'whitey'] as const
export type MarkdownPdfTheme = (typeof MARKDOWN_PDF_THEMES)[number]

/** Where drafts go: Sky's own scratch space, private to the user and cleared by the system. */
export const MARKDOWN_PDF_DRAFTS_DIR = path.join(tmpdir(), 'sky-pdf-drafts')

const THEMES_DIR = new URL('./themes', import.meta.url).pathname

/** Page breaks: a heading stays with what follows it; rows, pictures, charts, code and quotes stay whole. */
const PAGINATION_CSS = `h1, h2, h3, h4, h5, h6 { break-after: avoid; }
tr, img, svg, figure, pre, blockquote { break-inside: avoid; }
p, li { orphans: 3; widows: 3; }
img.sky-emoji { display: inline-block; width: 1.35em; height: 1.35em; max-width: none; max-height: none; margin: 0 0.05em; vertical-align: -0.25em; object-fit: contain; border: 0; border-radius: 0; background: none; }`

/** An image source starting `~/`, which browsers do not expand. */
const HOME_IMAGE_SOURCE = /(<img\b[^>]*?\ssrc=["'])~\//gi

export interface MarkdownPdfOptions {
  /** The PDF's path; defaults to `<outputDir>/<file name>.pdf`. */
  output?: string
  /** The PDF's title; defaults to the file name. */
  title?: string
  /** Defaults to `github`. */
  theme?: MarkdownPdfTheme
  /** Optional custom Slack workspace emoji catalog for rendering workspace emoji images in the PDF. */
  slackEmoji?: SlackEmojiStore
}

export interface MarkdownPdf {
  /** Where the PDF was saved: the requested path, or `-2`, `-3`… beside it when that name was taken. */
  pdfPath: string
  /** Image sources, as written in the markdown, that could not be loaded. */
  missingImages: string[]
}

/** Renders a markdown file to a new PDF. */
export async function exportMarkdownPdf(file: string, options: MarkdownPdfOptions = {}): Promise<MarkdownPdf> {
  const basename = path.basename(file, path.extname(file))
  const [raw, css] = await Promise.all([
    readTextFile(file),
    readTextFile(path.join(THEMES_DIR, `${options.theme ?? 'github'}.css`)),
  ])
  const html = await markdownPdfHtml(raw, {
    title: options.title ?? basename,
    css,
    baseUrl: pathToFileURL(path.dirname(path.resolve(file)) + path.sep).href,
    slackEmoji: options.slackEmoji,
  })
  const { pdf, missingImages } = await printPdf(html)
  const pdfPath = await writeNewFile(options.output ?? path.join(DIR_OUTPUT, `${basename}.pdf`), pdf)
  return { pdfPath, missingImages }
}

/**
 * The page a markdown document prints from, without its frontmatter and HTML comments.
 * Relative image sources resolve against `baseUrl`, the markdown file's folder.
 */
export async function markdownPdfHtml(
  raw: string,
  { title, css, baseUrl, slackEmoji }: { title: string; css: string; baseUrl: string; slackEmoji?: SlackEmojiStore },
): Promise<string> {
  const { markdown } = splitYamlMarkdown(raw)
  // Comments such as `<!-- CONTEXT: … -->` blocks stay out of the PDF.
  const cleaned = markdown.replace(/<!--[\s\S]*?-->/g, '').trim()
  const emojiResolver = slackEmoji ? await slackEmoji.prepare() : standardEmojiResolver
  const localFiles = new Map<string, string>()
  if (slackEmoji) {
    // Pre-cache custom emoji images referenced in the document so Chromium prints them from file:// URLs.
    const collector = new Marked({ gfm: true, breaks: true }).use(slackEmojiExtension(emojiResolver))
    const names = new Set<string>()
    collector.walkTokens(collector.lexer(cleaned), (token) => {
      if (token.type === 'slackEmoji') {
        const emojiToken = token as SlackEmojiToken
        if (emojiToken.emoji.kind === 'image') names.add(emojiToken.emoji.name)
      }
    })
    await Promise.all(
      [...names].map(async (name) => {
        const local = await slackEmoji.localImageFile(name)
        if (local) localFiles.set(name, pathToFileURL(local).href)
      }),
    )
  }
  const parser = new Marked({ gfm: true, breaks: true }).use(
    slackEmojiExtension(emojiResolver, {
      renderImage: (emoji) => {
        const fileUrl = localFiles.get(emoji.name)
        const label = `:${escapeHtml(emoji.name)}:`
        return fileUrl ? `<img class="sky-emoji" src="${escapeHtml(fileUrl)}" alt="${label}">` : label
      },
    }),
  )
  const bodyHtml = (await parser.parse(cleaned)).replace(HOME_IMAGE_SOURCE, `$1${pathToFileURL(homedir()).href}/`)
  return `<!DOCTYPE html>
<html>
<head>
<meta charset="utf-8">
<base href="${escapeHtml(baseUrl)}">
<title>${escapeHtml(title)}</title>
<style>
${css}
</style>
<style>
${PAGINATION_CSS}
</style>
</head>
<body>
<article class="markdown-body">
${bodyHtml}
</article>
</body>
</html>`
}

async function printPdf(html: string): Promise<{ pdf: Buffer; missingImages: string[] }> {
  const executablePath = await browserBinary()
  if (!executablePath) throw new NoBrowserError()
  // Printed from a file rather than setContent's about:blank, which may not load local pictures.
  const dir = await mkdtemp(path.join(tmpdir(), 'sky-markdown-pdf-'))
  const browser = await chromium.launch({ headless: true, executablePath })
  try {
    const pagePath = path.join(dir, 'page.html')
    await writeFile(pagePath, html)
    const page = await browser.newPage()
    await page.goto(pathToFileURL(pagePath).href, { waitUntil: 'networkidle' })
    const sources = await page.evaluate(() =>
      Promise.all(
        Array.from(document.images, (image) =>
          image.decode().then(
            () => '',
            () => image.getAttribute('src') ?? '',
          ),
        ),
      ),
    )
    const pdf = await page.pdf({
      format: 'A4',
      margin: { top: '1in', right: '1in', bottom: '1in', left: '1in' },
      printBackground: true,
    })
    return { pdf, missingImages: sources.filter(Boolean) }
  } finally {
    await browser.close()
    await rm(dir, { recursive: true, force: true })
  }
}

/** Writes `bytes` to `target`, or to `-2`, `-3`… beside it while that name is taken; returns the path used. */
async function writeNewFile(target: string, bytes: Uint8Array): Promise<string> {
  await mkdir(path.dirname(target), { recursive: true })
  const extension = path.extname(target)
  const stem = target.slice(0, target.length - extension.length)
  for (let suffix = 1; ; suffix++) {
    const candidate = suffix === 1 ? target : `${stem}-${suffix}${extension}`
    try {
      await writeFile(candidate, bytes, { flag: 'wx' })
      return candidate
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
    }
  }
}

function escapeHtml(value: string): string {
  return value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;')
}
