/**
 * A voice note's sound, sent in a form a browser plays. Most voice notes are
 * saved as they arrived, and a browser plays those as they are. An iMessage
 * voice note is a `.caf`, which only Safari plays, so that one is converted
 * once and the copy kept among Sky's own disposable files.
 *
 * Only a file the message's own document names is ever sent: the route
 * cannot be pointed at another file in the notebook.
 */

import { createHash } from 'node:crypto'
import { mkdir, readFile, rename, rm, stat } from 'node:fs/promises'
import * as os from 'node:os'
import * as path from 'node:path'
import { serveStatic } from '@hono/node-server/serve-static'
import type { Context } from 'hono'
import extractAudio from '#lib/media/ffmpeg/extractAudio.ts'
import { parseAttachments } from '#shared/models/Markdown/Document/attachment.ts'
import Document from '#shared/models/Markdown/Document/mod.ts'
import { attachmentCandidates } from '../attachments/mod.ts'
import { readMarkdownContent } from '../markdown-preview/content.ts'
import { isPathWithinRoot, resolveMarkdownPreviewRequest } from '../markdown-preview/request.ts'

export interface ConversationSoundOptions {
  /** Where the days' attachments are kept */
  userDataDir: string
  /** Where a converted copy is kept; the system's temporary folder unless said */
  cacheDir?: string
  /** Writes `output` as sound a browser plays, from `input`; ffmpeg unless a test scripts it */
  convert?: (input: string, output: string) => Promise<void>
}

/** Sound a browser plays as it is, by extension. */
const PLAYS: Record<string, string> = {
  '.m4a': 'audio/mp4',
  '.mp4': 'audio/mp4',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.ogg': 'audio/ogg',
  '.oga': 'audio/ogg',
  '.opus': 'audio/ogg',
  '.aac': 'audio/aac',
  '.webm': 'audio/webm',
  '.flac': 'audio/flac',
}

/** Sound that is converted first: what a phone records and a browser other than Safari will not play. */
const CONVERTS = new Set(['.caf', '.amr', '.aiff', '.aif', '.3gp'])

const extensionOf = (file: string) => path.extname(file).toLowerCase()

/** Whether a file is a recording of sound alone, as a voice note is saved: a video with sound is not one. */
export function isRecording(file: string): boolean {
  const extension = extensionOf(file)
  return CONVERTS.has(extension) || (extension in PLAYS && extension !== '.mp4' && extension !== '.webm')
}

/** Where the page asks for a voice note's sound: the message's document, and the file as the document names it. */
export function soundHref(relativePath: string, file: string): string {
  return `/explorer/_api/conversation/sound?path=${encodeURIComponent(relativePath)}&file=${encodeURIComponent(file)}`
}

/** Listening quality for speech: a phone's voice note carries no more than this. */
const convertWithFfmpeg = async (input: string, output: string) => {
  await extractAudio(input, { outputPath: output, sampleRateHz: 24_000, channels: 1, bitrateKbps: 64 })
}

/** Conversions under way, so two asks for one voice note start one conversion. */
const converting = new Map<string, Promise<string>>()

/** The converted copy of a recording, made once for the file as it is now. */
async function converted(source: string, options: ConversationSoundOptions): Promise<string> {
  const info = await stat(source)
  const key = createHash('sha256').update(`${source}\n${info.size}\n${info.mtimeMs}`).digest('hex').slice(0, 40)
  const dir = options.cacheDir ?? path.join(os.tmpdir(), 'sky-voice-notes')
  const copy = path.join(dir, `${key}.m4a`)
  try {
    if ((await stat(copy)).size > 0) return copy
  } catch {
    // Not converted yet.
  }
  const running = converting.get(copy)
  if (running) return running
  const work = (async () => {
    await mkdir(dir, { recursive: true })
    // Written beside its final name and moved into place, so a player never reads half a file.
    const partial = path.join(dir, `${key}.partial.m4a`)
    try {
      await (options.convert ?? convertWithFfmpeg)(source, partial)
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

/** The files a message document names: its `attachments:`, and a Slack file's original where it is kept locally. */
export function namedFiles(content: string): Set<string> {
  const doc = Document.fromMarkdown(content)
  const names = new Set(parseAttachments(doc.yaml['attachments']).map((attachment) => attachment.file))
  for (const match of doc.markdown.matchAll(/\[Original file\]\((?:<([^>]+)>|([^)\s]+))\)/g)) {
    const src = match[1] ?? match[2]
    if (src && !/^[a-z][a-z0-9+.-]*:/i.test(src)) names.add(src)
  }
  return names
}

/** Sound goes out in the byte ranges a player asks for: that is how it jumps, and Safari plays nothing else. */
async function send(c: Context, file: string, type: string): Promise<Response> {
  const ranged = await serveStatic({ path: file })(c, async () => {})
  if (!ranged) return c.body(await readFile(file), 200, { 'content-type': type, 'cache-control': 'no-cache' })
  ranged.headers.set('Content-Type', type)
  ranged.headers.set('Accept-Ranges', 'bytes')
  ranged.headers.set('Cache-Control', 'no-cache')
  return ranged
}

/** `GET /conversation/sound?path=<message document>&file=<a file it names>` */
export async function serveConversationSound(
  c: Context,
  options: { markdownBaseDir: string; markdownDirs: string[] } & ConversationSoundOptions,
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
  if (!file || !namedFiles(content).has(file)) return c.json({ message: 'That is not a file this message names.' }, 404)

  const base = path.resolve(options.markdownBaseDir)
  const media = path.resolve(options.userDataDir)
  const beside = path.posix.join(path.posix.dirname(relativePath), file)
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
    const type = PLAYS[extensionOf(candidate)]
    if (type) return send(c, candidate, type)
    try {
      return await send(c, await converted(candidate, options), 'audio/mp4')
    } catch (err) {
      return c.json({ message: err instanceof Error ? err.message : 'The voice note could not be converted.' }, 500)
    }
  }
  return c.json({ message: 'That file is no longer where Sky saved it.' }, 404)
}
