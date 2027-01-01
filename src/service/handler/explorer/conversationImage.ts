/**
 * A message's image, sent in a form a browser displays. Most images are saved
 * in formats every browser decodes directly (PNG, JPEG, WebP, GIF, AVIF), and
 * the file route serves those as they are. iPhone photos arrive as `.heic` or
 * `.heif` (and older scans as `.tiff`), which Chromium and Firefox will not
 * draw; on macOS those are converted once to JPEG via `sips` and the copy kept
 * among Sky's own disposable files.
 *
 * Only a file the message's own document names is ever sent: the route cannot
 * be pointed at another file in the notebook.
 */

import { createHash } from 'node:crypto'
import { mkdir, readFile, rename, rm, stat } from 'node:fs/promises'
import * as os from 'node:os'
import * as path from 'node:path'
import type { Context } from 'hono'
import { runExecutable } from '#lib/sys/mod.ts'
import { parseAttachments } from '#shared/models/Markdown/Document/attachment.ts'
import Document from '#shared/models/Markdown/Document/mod.ts'
import { attachmentCandidates } from '../attachments/mod.ts'
import { readMarkdownContent } from '../markdown-preview/content.ts'
import { isPathWithinRoot, resolveMarkdownPreviewRequest } from '../markdown-preview/request.ts'

export interface ConversationImageOptions {
  /** Where the days' attachments are kept */
  userDataDir: string
  /** Where a converted copy is kept; the system's temporary folder unless said */
  cacheDir?: string
  /** Writes `output` as a JPEG a browser draws, from `input`; macOS `sips` unless a test scripts it */
  convert?: (input: string, output: string) => Promise<void>
}

/** Images every browser draws directly, by extension. */
const NATIVE: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
  '.bmp': 'image/bmp',
  '.svg': 'image/svg+xml',
}

/** Images converted once to JPEG so Chromium and Firefox draw them too. */
const CONVERTS = new Set(['.heic', '.heif', '.tif', '.tiff'])

const SCHEME = /^[a-z][a-z0-9+.-]*:/i

const extensionOf = (file: string) => path.posix.extname(file.split(/[?#]/)[0]!).toLowerCase()

/** Whether a file is an image that a message can show as a thumbnail. */
export function isImage(file: string): boolean {
  const extension = extensionOf(file)
  return extension in NATIVE || CONVERTS.has(extension)
}

/** Whether a file needs conversion before non-Safari browsers can draw it. */
export function needsImageConversion(file: string): boolean {
  return CONVERTS.has(extensionOf(file))
}

/** Where the page asks for a converted image: the message's document, and the file as it names it. */
export function imageHref(relativePath: string, file: string): string {
  return `/explorer/_api/conversation/image?path=${encodeURIComponent(relativePath)}&file=${encodeURIComponent(file)}`
}

/** The URL an `<img>` loads: the file route for browser-native formats, the conversion route for HEIC/TIFF. */
export function imageSrc(relativePath: string, file: string, href: string, canConvert: boolean): string {
  return canConvert && needsImageConversion(file) ? imageHref(relativePath, file) : href
}

/** Decode each segment of a markdown path, preserving any segment that is not valid percent-encoding. */
export function decodeFilePath(value: string): string {
  return value
    .split(/[?#]/)[0]!
    .split('/')
    .map((part) => {
      try {
        return decodeURIComponent(part)
      } catch {
        return part
      }
    })
    .join('/')
}

/** Convert HEIC/HEIF/TIFF to JPEG with macOS `sips`. */
const convertWithSips = async (input: string, output: string) => {
  if (process.platform !== 'darwin') throw new Error('Image preview conversion requires macOS.')
  const run = await runExecutable('sips', ['-s', 'format', 'jpeg', '-s', 'formatOptions', '88', input, '--out', output])
  if (!run.success) throw new Error(run.stderr.trim() || 'Could not convert this image.')
}

/** Conversions under way, so two asks for one photo start one conversion. */
const converting = new Map<string, Promise<string>>()

/** The converted copy of an image, made once for the file as it is now. */
async function converted(source: string, options: ConversationImageOptions): Promise<string> {
  const info = await stat(source)
  const key = createHash('sha256').update(`${source}\n${info.size}\n${info.mtimeMs}`).digest('hex').slice(0, 40)
  const dir = options.cacheDir ?? path.join(os.tmpdir(), 'sky-message-images')
  const copy = path.join(dir, `${key}.jpg`)
  try {
    if ((await stat(copy)).size > 0) return copy
  } catch {
    // Not converted yet.
  }
  const running = converting.get(copy)
  if (running) return running
  const work = (async () => {
    await mkdir(dir, { recursive: true })
    // Written beside its final name and moved into place, so a browser never reads half a file.
    const partial = path.join(dir, `${key}.${process.pid}.partial.jpg`)
    try {
      await (options.convert ?? convertWithSips)(source, partial)
      await rename(partial, copy)
    } finally {
      await rm(partial, { force: true })
    }
    return copy
  })()
  converting.set(copy, work)
  try {
    return await work
  } finally {
    converting.delete(copy)
  }
}

/**
 * Local files a message document names: `attachments:`, Slack's `[Original file](...)`,
 * and any relative Markdown link or image target. Both raw and percent-decoded forms
 * are accepted so filenames with spaces match regardless of how the markdown wrote them.
 */
export function namedImageFiles(content: string): Set<string> {
  const doc = Document.fromMarkdown(content)
  const names = new Set<string>()
  const add = (value: string) => {
    const clean = value.trim()
    if (!clean || SCHEME.test(clean) || clean.startsWith('/') || clean.startsWith('#')) return
    names.add(clean)
    names.add(decodeFilePath(clean))
  }
  for (const attachment of parseAttachments(doc.yaml['attachments'])) add(attachment.file)
  for (const match of doc.markdown.matchAll(/!?\[(?:\\.|[^\]])*\]\((?:<([^>]+)>|([^)\s]+))\)/g)) {
    const src = match[1] ?? match[2]
    if (src) add(src)
  }
  return names
}

/** `GET /conversation/image?path=<message document>&file=<a file it names>` */
export async function serveConversationImage(
  c: Context,
  options: { markdownBaseDir: string; markdownDirs: string[] } & ConversationImageOptions,
): Promise<Response> {
  const file = c.req.query('file') ?? ''
  const request = resolveMarkdownPreviewRequest(
    c.req.query('path') ?? '',
    undefined,
    options.markdownBaseDir,
    options.markdownDirs,
  )
  if (!request.ok) return c.json({ message: request.message }, request.status)
  const relativePath = request.value.relativePath
  if (!/(^|\/)actions\/messages\/[^/]+\.md$/.test(relativePath))
    return c.json({ message: `${relativePath} is not a message` }, 404)
  let content: string
  try {
    content = (await readMarkdownContent(request.value.filePath)).content
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return c.json({ message: `no file at ${relativePath}` }, 404)
    throw err
  }
  const decoded = decodeFilePath(file)
  const allowed = namedImageFiles(content)
  if (!file || (!allowed.has(file) && !allowed.has(decoded)) || !isImage(decoded))
    return c.json({ message: 'That is not an image this message names.' }, 404)

  const base = path.resolve(options.markdownBaseDir)
  const media = path.resolve(options.userDataDir)
  const beside = path.posix.join(path.posix.dirname(relativePath), decoded)
  const candidates = [
    ...[path.resolve(base, beside)].filter((candidate) => isPathWithinRoot(candidate, base)),
    ...attachmentCandidates(beside, media, relativePath).filter((candidate) => isPathWithinRoot(candidate, media)),
  ]
  for (const candidate of candidates) {
    try {
      if (!(await stat(candidate)).isFile()) continue
    } catch {
      continue
    }
    const native = NATIVE[extensionOf(candidate)]
    if (native) return c.body(await readFile(candidate), 200, { 'content-type': native, 'cache-control': 'no-cache' })
    try {
      const copy = await converted(candidate, options)
      return c.body(await readFile(copy), 200, { 'content-type': 'image/jpeg', 'cache-control': 'no-cache' })
    } catch (err) {
      return c.json({ message: err instanceof Error ? err.message : 'The image could not be converted.' }, 500)
    }
  }
  return c.json({ message: 'That file is no longer where Sky saved it.' }, 404)
}
