/**
 * The explorer — the notebook's markdown as a tree you open one directory
 * at a time, and any file in it rendered to read. Nothing here walks the
 * whole notebook: a directory is listed when it is opened, a file is read
 * when it is looked at. Editing stays with the block editor.
 */

import { stat } from 'node:fs/promises'
import * as path from 'node:path'
import { Hono } from 'hono'
import { Marked } from 'marked'
import { slackEmojiExtension, type SlackEmojiStore, standardEmojiResolver } from '#lib/emoji/mod.ts'
import { revealLabelFor } from '#lib/photos/reveal.ts'
import { exists, readDir } from '#shared/fs/mod.ts'
import type MarkdownStore from '#shared/models/Markdown/Store/mod.ts'
import splitYamlMarkdown from '#shared/models/Markdown/util/splitYamlMarkdown.ts'
import parseTimePath from '#shared/nbfs/parseTimePath.ts'
import type { ZonedDateTime } from '#universal/dates/nbdt/mod.ts'
import { isLocalRequest, localRequestsOnly } from '../localRequest.ts'
import { readMarkdownContent } from '../markdown-preview/content.ts'
import {
  isPathWithinRoot,
  isPathWithinRoots,
  resolveMarkdownPreviewRequest,
  toNotebookRelativePath,
} from '../markdown-preview/request.ts'
import {
  buildExplorerOverview,
  createNoteFile,
  enrichEntries,
  type ExplorerOverview,
  type ExplorerOverviewFolder,
  type ExplorerRecentItem,
  revealExplorerTarget,
  shortNotebookPath,
} from './browse.ts'
import { type ConversationViewOptions, readConversationView } from './conversation.ts'
import { serveConversationImage } from './conversationImage.ts'
import { serveConversationSound } from './conversationSound.ts'
import { type MeetingViewOptions, readMeetingView } from './meeting.ts'
import { createRemoveRoutes, type ExplorerRemoveOptions } from './remove.ts'

export type { ExplorerOverview, ExplorerOverviewFolder, ExplorerRecentItem }

export interface ExplorerRoutesOptions {
  /** The notebook root that every path is relative to */
  markdownBaseDir: string
  /** The directories the explorer shows — its roots */
  markdownDirs: string[]
  /** In-memory notebook index for overview counts, recent notes, and directory titles (optional) */
  store?: () => MarkdownStore | null
  /** Notebook clock used to stamp new notes created from Explorer (optional) */
  clock?: () => ZonedDateTime | null
  /** Override OS file manager reveal in tests */
  reveal?: (absolutePath: string) => Promise<{ ok: true; label: string } | { ok: false; message: string }>
  /** Override host platform for reveal labels in tests */
  platform?: NodeJS.Platform
  /** Where a deleted file goes, and which day lets go of its line; without this the ⋯ menu's Delete has no route */
  remove?: ExplorerRemoveOptions
  /** The notebook index and the people pages, for a meeting's page; without them /meeting is not served */
  meeting?: MeetingViewOptions
  /** The same, and the owner's names, for a conversation's page; without them /conversation is not served */
  conversation?: ConversationViewOptions
  /** Custom Slack workspace emoji catalog and local image cache; without it, standard Unicode shortcodes still render */
  slackEmoji?: SlackEmojiStore
}

export interface ExplorerEntry {
  name: string
  /** Relative to the notebook root */
  path: string
  kind: 'dir' | 'file'
  /** Display title when `?meta=1` is requested and metadata is available */
  title?: string
  /** Secondary context (e.g. role · org) when `?meta=1` is requested */
  subtitle?: string
  /** Up to 3 frontmatter tags when `?meta=1` is requested */
  tags?: string[]
  /** Direct subdirectory + markdown count for directories when `?meta=1` is requested */
  itemCount?: number
  /** File or folder mtime in epoch milliseconds when `?meta=1` is requested */
  updatedAt?: number
  /** Best-known YYYY-MM-DD date from frontmatter or time path when `?meta=1` is requested */
  updatedDate?: string
}

export interface ExplorerListing {
  /** The directory listed, relative to the notebook root; '' for the roots */
  path: string
  /** Directories first, then markdown files, each in natural order */
  entries: ExplorerEntry[]
  /** Included when `?meta=1` is requested */
  canReveal?: boolean
  revealLabel?: string
  notebookPath?: string
}

export interface ExplorerDoc {
  /** Relative to the notebook root */
  path: string
  /** The YAML frontmatter as written; '' when the file has none */
  frontmatter: string
  /** The body rendered to HTML, HTML comments left out */
  html: string
  version: number
  /** The day a document under time/ belongs to, `YYYY-MM-DD` — whose files are its files */
  day?: string
}

type Refusal = { ok: false; status: 400 | 403; message: string }

const COMMENT = /<!--[\s\S]*?-->/g

function byKindThenName(a: ExplorerEntry, b: ExplorerEntry): number {
  if (a.kind !== b.kind) return a.kind === 'dir' ? -1 : 1
  return a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' })
}

/** The roots: the configured directories that exist. */
async function listRoots(options: ExplorerRoutesOptions): Promise<ExplorerListing> {
  const base = path.resolve(options.markdownBaseDir)
  const present = await Promise.all(options.markdownDirs.map(async (dir) => ((await exists(dir)) ? dir : null)))
  const entries = present
    .filter((dir): dir is string => dir !== null)
    .map((dir) => ({ name: path.basename(dir), path: toNotebookRelativePath(base, dir), kind: 'dir' as const }))
  entries.sort(byKindThenName)
  return { path: '', entries }
}

/** A directory the explorer may list: inside the notebook, under one of its roots. */
function resolveDir(
  param: string,
  options: ExplorerRoutesOptions,
): { ok: true; dir: string; relativePath: string } | Refusal {
  if (path.isAbsolute(param)) return { ok: false, status: 400, message: 'a notebook-relative path is required' }
  const base = path.resolve(options.markdownBaseDir)
  const dir = path.resolve(base, path.normalize(param))
  if (!isPathWithinRoot(dir, base)) return { ok: false, status: 403, message: 'outside the notebook' }
  if (!isPathWithinRoots(dir, options.markdownDirs)) {
    return { ok: false, status: 403, message: 'outside the directories the explorer shows' }
  }
  return { ok: true, dir, relativePath: toNotebookRelativePath(base, dir) }
}

/** One level: the directories and markdown files directly inside `dir`; null when it is not a directory. */
async function listDir(dir: string, relativePath: string, base: string): Promise<ExplorerListing | null> {
  const entries: ExplorerEntry[] = []
  try {
    for await (const entry of readDir(dir)) {
      if (entry.name.startsWith('.')) continue
      const isMarkdown = entry.isFile && path.extname(entry.name).toLowerCase() === '.md'
      if (!entry.isDirectory && !isMarkdown) continue
      entries.push({
        name: entry.name,
        path: toNotebookRelativePath(base, path.join(dir, entry.name)),
        kind: entry.isDirectory ? 'dir' : 'file',
      })
    }
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code
    if (code === 'ENOENT' || code === 'ENOTDIR') return null
    throw err
  }
  entries.sort(byKindThenName)
  return { path: relativePath, entries }
}

/** The file rendered to read: frontmatter kept aside, comments left out, the rest as HTML. */
async function readDoc(
  param: string,
  options: ExplorerRoutesOptions,
): Promise<{ ok: true; doc: ExplorerDoc } | Refusal | { ok: false; status: 404; message: string }> {
  // The column asks for a path as a file before it asks for it as a directory: a directory is not here, not wrong.
  if (param && path.extname(param).toLowerCase() !== '.md')
    return { ok: false, status: 404, message: `no file at ${param}` }
  const request = resolveMarkdownPreviewRequest(param, undefined, options.markdownBaseDir, options.markdownDirs)
  if (!request.ok) return request
  try {
    const snapshot = await readMarkdownContent(request.value.filePath)
    const { yaml, markdown } = splitYamlMarkdown(snapshot.content)
    const body = markdown.replace(COMMENT, '').trim()
    const time = parseTimePath(request.value.relativePath)
    let html = ''
    if (body.length > 0) {
      const emoji = options.slackEmoji ? await options.slackEmoji.prepare() : standardEmojiResolver
      const parser = new Marked({ gfm: true, breaks: true }).use(slackEmojiExtension(emoji))
      html = resolveImageSources(await parser.parse(body), request.value.relativePath)
    }
    return {
      ok: true,
      doc: {
        path: request.value.relativePath,
        frontmatter: yaml,
        // Captured messages and the editor's Shift+Enter write bare single newlines; keep them visible when reading.
        html,
        version: snapshot.version,
        ...(time?.kind === 'day' ? { day: time.date.toString() } : {}),
      },
    }
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
      return { ok: false, status: 404, message: `no file at ${request.value.relativePath}` }
    }
    throw err
  }
}

export function createExplorerRoutes(options: ExplorerRoutesOptions): Hono {
  const app = new Hono()

  const isLocal = (c: { req: { url: string; method: string; header: (name: string) => string | undefined } }) =>
    isLocalRequest({
      url: c.req.url,
      method: c.req.method,
      origin: c.req.header('Origin'),
      site: c.req.header('Sec-Fetch-Site'),
      mode: c.req.header('Sec-Fetch-Mode'),
      dest: c.req.header('Sec-Fetch-Dest'),
    })

  // GET /overview       → root overview: unified folders with counts/dates + recently updated notes
  app.get('/overview', async (c) => {
    const roots = await listRoots(options)
    return c.json(await buildExplorerOverview(roots.entries, options, isLocal(c)))
  })

  // GET /dir            → the roots
  // GET /dir?path=a/b   → what is directly inside a/b (`&meta=1` enriches with titles, tags, counts, mtimes)
  app.get('/dir', async (c) => {
    const param = c.req.query('path') ?? ''
    const withMeta = c.req.query('meta') === '1'
    if (param === '') {
      const roots = await listRoots(options)
      if (!withMeta) return c.json(roots)
      return c.json({
        ...roots,
        entries: await enrichEntries(roots.entries, options),
        canReveal: isLocal(c),
        revealLabel: revealLabelFor(options.platform),
        notebookPath: shortNotebookPath(options.markdownBaseDir),
      })
    }
    const resolved = resolveDir(param, options)
    if (!resolved.ok) return c.json({ message: resolved.message }, resolved.status)
    const listing = await listDir(resolved.dir, resolved.relativePath, path.resolve(options.markdownBaseDir))
    if (!listing) return c.json({ message: `no directory at ${resolved.relativePath}` }, 404)
    if (!withMeta) return c.json(listing)
    return c.json({
      ...listing,
      entries: await enrichEntries(listing.entries, options),
      canReveal: isLocal(c),
      revealLabel: revealLabelFor(options.platform),
      notebookPath: shortNotebookPath(options.markdownBaseDir),
    })
  })

  // POST /create        → create a timestamped Markdown note inside a validated directory
  app.post('/create', localRequestsOnly(), async (c) => {
    const body = (await c.req.json().catch(() => null)) as { dir?: unknown; title?: unknown } | null
    const dirParam = typeof body?.dir === 'string' ? body.dir.trim().replace(/^\/+|\/+$/g, '') : ''
    const rawTitle = typeof body?.title === 'string' ? body.title.trim() : ''
    if (!rawTitle) return c.json({ message: 'Enter a title for the new note.' }, 400)
    if (rawTitle.length > 200) return c.json({ message: 'Keep the note title under 200 characters.' }, 400)
    if (!dirParam) return c.json({ message: 'Choose a folder for the new note.' }, 400)
    const resolved = resolveDir(dirParam, options)
    if (!resolved.ok) return c.json({ message: resolved.message }, resolved.status)
    const info = await stat(resolved.dir).catch(() => null)
    if (!info?.isDirectory()) return c.json({ message: `no directory at ${resolved.relativePath}` }, 404)
    try {
      const created = await createNoteFile(resolved.dir, path.resolve(options.markdownBaseDir), rawTitle, options.clock)
      return c.json(created, 201)
    } catch (err) {
      return c.json({ message: err instanceof Error ? err.message : 'Could not create the note.' }, 500)
    }
  })

  // POST /reveal        → open a notebook folder (or file) in Finder / host file manager
  app.post('/reveal', localRequestsOnly(), async (c) => {
    const body = (await c.req.json().catch(() => null)) as { path?: unknown } | null
    const param = typeof body?.path === 'string' ? body.path.trim().replace(/^\/+|\/+$/g, '') : ''
    let target: string
    if (param === '') {
      target = path.resolve(options.markdownBaseDir)
    } else {
      const resolvedDir = resolveDir(param, options)
      if (!resolvedDir.ok) return c.json({ message: resolvedDir.message }, resolvedDir.status)
      target = resolvedDir.dir
    }
    const info = await stat(target).catch(() => null)
    if (!info) return c.json({ message: `not found: ${param || 'notebook'}` }, 404)
    const result = await revealExplorerTarget(target, info.isDirectory(), options)
    if (!result.ok) return c.json({ message: result.message }, 500)
    return c.json({ ok: true, label: result.label })
  })

  // GET /doc?path=a/b.md → the file, rendered
  app.get('/doc', async (c) => {
    const result = await readDoc(c.req.query('path') ?? '', options)
    if (!result.ok) return c.json({ message: result.message }, result.status)
    return c.json(result.doc)
  })

  // GET /meeting?path=a/b.md → the meeting's page: its people, its thread, what it is filed under
  if (options.meeting) {
    const meeting = options.meeting
    app.get('/meeting', async (c) => {
      const query = { path: c.req.query('path'), day: c.req.query('day'), slug: c.req.query('slug') }
      const result = await readMeetingView(query, { ...options, ...meeting })
      if (!result.ok) return c.json({ message: result.message }, result.status)
      return c.json(result.view)
    })
  }

  // GET /conversation?day=&slug= → a message file's page: its messages, and the other days of its thread
  if (options.conversation) {
    const conversation = options.conversation
    app.get('/conversation', async (c) => {
      const query = { path: c.req.query('path'), day: c.req.query('day'), slug: c.req.query('slug') }
      const result = await readConversationView(query, {
        ...options,
        ...conversation,
        slackEmoji: conversation.slackEmoji ?? options.slackEmoji,
      })
      if (!result.ok) return c.json({ message: result.message }, result.status)
      return c.json(result.view)
    })
    // GET /conversation/sound?path=&file= → a voice note's recording, in a form a browser plays
    const sound = conversation.sound
    if (sound) app.get('/conversation/sound', (c) => serveConversationSound(c, { ...options, ...sound }))
    // GET /conversation/image?path=&file= → an image attachment, converted when a browser will not draw it as saved
    const image = conversation.image ?? (sound ? { userDataDir: sound.userDataDir } : undefined)
    if (image) app.get('/conversation/image', (c) => serveConversationImage(c, { ...options, ...image }))
  }

  // GET /emoji/slack/:name → a cached custom Slack workspace emoji image, served locally
  if (options.slackEmoji) {
    const slackEmoji = options.slackEmoji
    app.get('/emoji/slack/:name', async (c) => {
      const name = c.req.param('name') ?? ''
      const cached = await slackEmoji.serveImage(name)
      if (!cached) return c.json({ message: 'Emoji not found.' }, 404)
      const immutable = c.req.query('v') === cached.version
      return c.body(new Uint8Array(cached.bytes), 200, {
        'content-type': cached.contentType,
        'cache-control': immutable ? 'public, max-age=31536000, immutable' : 'public, max-age=3600',
      })
    })
  }

  // POST /remove, POST /undo → Delete from the ⋯ menu, and its Undo
  if (options.remove) app.route('/', createRemoveRoutes(options, options.remove))

  return app
}

/** The explorer page for a notebook path: `/explorer`, or `/explorer/<path>` with each segment encoded. */
export function explorerHref(relativePath: string): string {
  const trimmed = relativePath.trim().replace(/^\/+/, '').replace(/\/+$/, '')
  return trimmed ? `/explorer/${trimmed.split('/').map(encodeURIComponent).join('/')}` : '/explorer'
}

/**
 * Relative sources in rendered HTML — an image's, or a link's to a file beside the document — point
 * at the file API (IMG-1 and CLP-16 in the reading view). Links to other documents stay as written.
 */
export function resolveImageSources(html: string, relativePath: string): string {
  const dir = relativePath.split('/').slice(0, -1)
  return html.replace(
    /(<(?:img|a)\b[^>]*\s(?:src|href)=")([^"]*)(")/gi,
    (whole, before: string, src: string, after: string) => {
      if (/^(?:[a-z][a-z0-9+.-]*:|\/|#)/i.test(src) || /\.md$/i.test(src)) return whole
      const parts = [...dir]
      for (const part of src.split('/')) {
        if (part === '..') parts.pop()
        else if (part !== '.' && part !== '') parts.push(decodeSegment(part))
      }
      const context = src.includes('/') ? `?document=${encodeURIComponent(relativePath)}` : ''
      return `${before}/docs/_api/file/${parts.map(encodeURIComponent).join('/')}${context}${after}`
    },
  )
}

/** A path segment as written in markdown — percent-encoded or not — as the name on disk. */
function decodeSegment(part: string): string {
  try {
    return decodeURIComponent(part)
  } catch {
    return part
  }
}
