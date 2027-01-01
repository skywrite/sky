import { readFile } from 'node:fs/promises'
import * as path from 'node:path'
import process from 'node:process'
import open from 'open'
import { chatHref } from '#lib/notebook/chatPage.ts'
import { conversationKeys, joinsDays, messageHref } from '#lib/notebook/messagePage.ts'
import openEditor from '#lib/shell/openEditor.ts'
import { runExecutable } from '#lib/sys/mod.ts'
import { loadSkyConfig, openSavedIn } from '#shared/config/loader.ts'
import type { OpenSavedTarget, SkyConfig } from '#shared/config/types.ts'
import Document from '#shared/models/Markdown/Document/mod.ts'
import computePreviousRef from '#shared/nbfs/computePreviousRef.ts'
import parseTimePath from '#shared/nbfs/parseTimePath.ts'
import type { PlainDate } from '#universal/dates/nbdt/mod.ts'

export interface OpenSavedFilesOptions {
  /** Notebook root directory (defaults to live config.dir). */
  baseDir?: string
  /** Sky web service port (defaults to live config.server.port). */
  port?: number
  /** Override the configured openSavedIn target (defaults to live config.openSavedIn ?? 'browser'). */
  target?: OpenSavedTarget
  /** Editor command override (defaults to live config.editor). */
  editor?: string
  /** Platform override for tests (defaults to process.platform). */
  platform?: NodeJS.Platform
  /** Config loader override for tests (defaults to loadSkyConfig). */
  loadConfig?: () => Pick<SkyConfig, 'dir' | 'editor' | 'openSavedIn' | 'server'>
  /** Executable runner override for tests (defaults to runExecutable). */
  run?: typeof runExecutable
  /** Cross-platform URL opener override for tests (defaults to open). */
  openUrl?: (url: string) => Promise<unknown>
  /** Editor opener override for tests (defaults to openEditor). */
  openInEditor?: (files: Array<{ file: string }>, editor?: string) => Promise<void>
}

export interface OpenSavedFilesResult {
  target: OpenSavedTarget
  opened: number
}

function validateRelativePath(rel: string, original: string): string {
  const normalized = rel.replaceAll('\\', '/').replace(/\/+$/, '')
  const parts = normalized.split('/')
  if (!normalized || path.isAbsolute(normalized) || parts.some((part) => !part || part === '.' || part === '..')) {
    throw new Error(`Invalid notebook path: ${original}`)
  }
  return parts.join('/')
}

/** Local Explorer URL for a notebook-relative path, matching openJournals and explorerHref. */
export function explorerFileUrl(relativePath: string, port: number): string {
  const clean = validateRelativePath(relativePath.trim(), relativePath)
  return `http://localhost:${port}/explorer/${clean.split('/').map(encodeURIComponent).join('/')}`
}

/** Normalize a captured file (notebook-relative or absolute inside baseDir) to a clean POSIX notebook-relative path. */
export function toNotebookRelativePath(file: string, baseDir: string): string {
  const raw = file.trim()
  if (!raw) throw new Error('Cannot open an empty file path.')
  if (path.isAbsolute(raw)) {
    const rel = path.relative(path.resolve(baseDir), path.resolve(raw))
    return validateRelativePath(rel, file)
  }
  return validateRelativePath(raw.replace(/^\.\//, ''), file)
}

/** A saved message about to open, and what its file says ties it to others. */
interface SavedMessage {
  /** Notebook-relative */
  path: string
  /** Its page, `/<day>/messages/<slug>` */
  href: string
  day: PlainDate
  yaml: Record<string, unknown>
}

/** A file's frontmatter; nothing for a file that cannot be read, which then opens by itself. */
async function frontmatterOf(file: string): Promise<Record<string, unknown>> {
  try {
    return Document.fromMarkdown(await readFile(file, 'utf8')).yaml
  } catch {
    return {}
  }
}

/** Whether the later file names the earlier one as its `previous:`. */
function follows(later: SavedMessage, earlier: SavedMessage): boolean {
  const previous = later.yaml['previous']
  if (typeof previous !== 'string' || !previous.trim()) return false
  try {
    return computePreviousRef(earlier.path, later.day) === previous.trim()
  } catch {
    return false
  }
}

/** A Slack or email thread saved as several days' files: the page joins those days, as it does here. */
function oneThread(a: SavedMessage, b: SavedMessage): boolean {
  if (!joinsDays(a.yaml['medium']) || !joinsDays(b.yaml['medium'])) return false
  const keys = conversationKeys(b.yaml)
  return conversationKeys(a.yaml).some((key) => keys.includes(key)) || follows(a, b) || follows(b, a)
}

/** The messages to open, one per conversation: a thread that runs over days is one page, opened at its newest day. */
function newestOfEach(messages: SavedMessage[]): Set<string> {
  const group = messages.map((_, at) => at)
  const find = (at: number): number => (group[at] === at ? at : (group[at] = find(group[at]!)))
  for (let a = 0; a < messages.length; a++) {
    for (let b = a + 1; b < messages.length; b++) {
      if (oneThread(messages[a]!, messages[b]!)) group[find(a)] = find(b)
    }
  }
  const order = (message: SavedMessage) => `${message.day.toString()} ${message.path}`
  const newest = new Map<number, SavedMessage>()
  messages.forEach((message, at) => {
    const held = newest.get(find(at))
    if (!held || order(message) > order(held)) newest.set(find(at), message)
  })
  return new Set([...newest.values()].map((message) => message.path))
}

/**
 * Where saved files open in the browser: a message on its own page, any other
 * file in the Explorer, which shows it as written.
 */
async function browserUrls(relativePaths: string[], baseDir: string, port: number): Promise<string[]> {
  const messages = new Map<string, SavedMessage>()
  for (const relPath of relativePaths) {
    const href = messageHref(relPath)
    const time = href ? parseTimePath(relPath) : null
    if (!href || time?.kind !== 'day') continue
    const yaml = await frontmatterOf(path.join(baseDir, relPath))
    messages.set(relPath, { path: relPath, href, day: time.date, yaml })
  }
  const opening = newestOfEach([...messages.values()])
  return relativePaths.flatMap((relPath) => {
    const message = messages.get(relPath)
    if (message) return opening.has(relPath) ? [`http://localhost:${port}${message.href}`] : []
    const chat = chatHref(relPath)
    return [chat ? `http://localhost:${port}${chat}` : explorerFileUrl(relPath, port)]
  })
}

/**
 * Open newly saved notebook files according to the user's `openSavedIn` preference:
 * - `'browser'` (default): open them in browser tabs, a message on its own page and
 *   any other file in the Explorer
 * - `'code'`: open the files on disk in the configured code editor
 * - `'none'`: do not open anything
 */
export async function openSavedFiles(
  files: readonly string[],
  options: OpenSavedFilesOptions = {},
): Promise<OpenSavedFilesResult> {
  const cfg = (options.loadConfig ?? loadSkyConfig)()
  const target = options.target ?? openSavedIn(cfg)
  if (files.length === 0 || target === 'none') return { target, opened: 0 }

  const baseDir = options.baseDir ?? cfg.dir
  const relativePaths = [...new Set(files.map((file) => toNotebookRelativePath(file, baseDir)))]

  if (target === 'code') {
    const editor = options.editor ?? cfg.editor
    const openFiles = options.openInEditor ?? ((items, ed) => openEditor(items, ed ? { editor: ed } : undefined))
    await openFiles(
      relativePaths.map((relPath) => ({ file: path.join(baseDir, relPath) })),
      editor,
    )
    return { target, opened: relativePaths.length }
  }

  const port = options.port ?? cfg.server.port
  const urls = await browserUrls(relativePaths, baseDir, port)
  const platform = options.platform ?? process.platform
  if (platform === 'darwin') {
    const run = options.run ?? runExecutable
    const result = await run('open', urls, { timeout: 10_000 })
    if (!result.success) {
      throw new Error(result.stderr.trim() || 'Could not open Explorer browser tabs.')
    }
  } else {
    const openUrl = options.openUrl ?? ((url: string) => open(url))
    for (const url of urls) await openUrl(url)
  }

  return { target, opened: urls.length }
}
