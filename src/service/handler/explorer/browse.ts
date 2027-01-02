/**
 * Explorer browse metadata, overview, note creation, and Finder reveal helpers.
 *
 * Keeps Explorer's single-level rule intact: directory listings never walk the
 * notebook recursively. Rich titles, counts, and recently updated files come
 * from the already-indexed in-memory `MarkdownStore` when available, with a
 * shallow single-level `stat`/`readDir` fallback for unindexed folders.
 */

import { open, stat } from 'node:fs/promises'
import * as os from 'node:os'
import * as path from 'node:path'
import { revealLabelFor, showInFileManager } from '#lib/photos/reveal.ts'
import slugify from '#lib/string/slugify.ts'
import { runExecutable } from '#lib/sys/mod.ts'
import { readDir } from '#shared/fs/mod.ts'
import type Document from '#shared/models/Markdown/Document/mod.ts'
import type MarkdownStore from '#shared/models/Markdown/Store/mod.ts'
import parseTimePath from '#shared/nbfs/parseTimePath.ts'
import { stringify as stringifyYaml } from '#shared/yaml/stringify/mod.ts'
import type { ZonedDateTime } from '#universal/dates/nbdt/mod.ts'
import { docDate } from '../home/docMeta.ts'
import { isPathWithinRoot, isPathWithinRoots, toNotebookRelativePath } from '../markdown-preview/request.ts'
import type { ExplorerEntry, ExplorerRoutesOptions } from './mod.ts'

export interface ExplorerRecentItem {
  /** Notebook-relative path */
  path: string
  /** Filename on disk */
  name: string
  /** Display title from frontmatter, heading, or filename */
  title: string
  /** Parent folder path formatted for display, e.g. `projects / open / Atlas` */
  folder: string
  /** File mtime in epoch ms when available */
  updatedAt?: number
  /** Best-known YYYY-MM-DD date from frontmatter or time path */
  updatedDate?: string
}

export interface ExplorerOverviewFolder {
  name: string
  /** Notebook-relative path */
  path: string
  kind: 'dir'
  noteCount: number
  updatedAt?: number
  updatedDate?: string
}

export interface ExplorerOverview {
  notebookPath: string
  totalNotes: number
  folders: ExplorerOverviewFolder[]
  recent: ExplorerRecentItem[]
  canReveal: boolean
  revealLabel: string
}

interface IndexedDoc {
  absolute: string
  relativePath: string
  root: string
  title: string
  subtitle?: string
  tags?: string[]
  updatedDate?: string
}

interface StoreSnapshot {
  version: number
  base: string
  byRel: Map<string, IndexedDoc>
  byRoot: Map<string, { count: number; latestDate?: string }>
  all: IndexedDoc[]
}

const HEADING_RE = /^#{1,6}\s+(.+?)\s*$/m
const ENTITY_ROOTS = new Set(['people', 'people-old', 'orgs', 'places', 'groups'])
const RECENT_SIDECAR_RE = /(?:^|\/)actions\/images\//
const LONG_MONTHS = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
]
const storeCache = new WeakMap<MarkdownStore, StoreSnapshot>()

function strings(value: unknown): string[] {
  if (typeof value === 'string') return value.trim() ? [value.trim()] : []
  return Array.isArray(value) ? value.flatMap(strings) : []
}

/** Strip common inline markdown punctuation from a heading line for clean row labels. */
function cleanHeading(raw: string): string {
  return raw
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/[*_`~]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
}

/** Human-readable display title for an indexed markdown document. */
export function displayTitleOf(doc: Document, relativePath: string): string {
  const root = relativePath.split('/')[0] ?? ''
  const titleKeys = ENTITY_ROOTS.has(root) ? ['name', 'title', 'summary'] : ['title', 'summary', 'name']
  for (const key of titleKeys) {
    const value = doc.yaml[key]
    if (typeof value === 'string' && value.trim().length > 0) return value.trim()
  }

  if (path.basename(relativePath) === 'day.md') {
    const parsed = parseTimePath(relativePath)
    if (parsed?.kind === 'day') {
      const month = LONG_MONTHS[parsed.start.month - 1]
      return month ? `${parsed.start.dayLong}, ${month} ${parsed.start.day}, ${parsed.start.year}` : parsed.start.ymd
    }
  }

  const heading = doc.markdown.match(HEADING_RE)
  if (heading?.[1]) {
    const cleaned = cleanHeading(heading[1])
    if (cleaned) return cleaned
  }

  return path.basename(relativePath, '.md')
}

function subtitleOf(doc: Document, title: string, root: string): string | undefined {
  const parts = [
    ...(ENTITY_ROOTS.has(root) ? strings(doc.yaml['title']) : []),
    ...strings(doc.yaml['role']),
    ...strings(doc.yaml['org']),
    ...strings(doc.yaml['organization']),
    ...strings(doc.yaml['where']),
  ].filter((part) => part.toLowerCase() !== title.toLowerCase())
  if (parts.length === 0) return undefined
  return [...new Set(parts)].join(' · ').slice(0, 120)
}

function snapshotStore(store: MarkdownStore, base: string, allowedRoots: string[]): StoreSnapshot {
  const cached = storeCache.get(store)
  if (cached && cached.version === store.version && cached.base === base) return cached

  const sources = [
    store.people.getAll(),
    store.orgs.getAll(),
    store.places.getAll(),
    store.projects.getAll(),
    store.projects.getDocuments(),
    store.goals.getAll(),
    store.decisions.getAll(),
    store.ideas.getAll(),
    store.streaks.getAll(),
    store.tracking.getAll(),
    store.time.getAll(),
    store.groups.getAll(),
    store.library.getAll(),
    store.ai.getAll(),
    store.other.getAll(),
  ]

  const byRel = new Map<string, IndexedDoc>()
  const byRoot = new Map<string, { count: number; latestDate?: string }>()
  const all: IndexedDoc[] = []

  for (const source of sources) {
    for (const { doc, path: absolute } of source.getAllItems()) {
      if (!isPathWithinRoot(absolute, base) || !isPathWithinRoots(absolute, allowedRoots)) continue
      const relativePath = toNotebookRelativePath(base, absolute)
      if (byRel.has(relativePath)) continue

      const root = relativePath.split('/')[0] ?? ''
      const title = displayTitleOf(doc, relativePath)
      const subtitle = subtitleOf(doc, title, root)
      const tags = [...doc.tags].slice(0, 3)

      let updatedDate: string | undefined
      try {
        updatedDate = docDate(doc, absolute)?.ymd
      } catch {
        updatedDate = undefined
      }

      const item: IndexedDoc = {
        absolute,
        relativePath,
        root,
        title,
        ...(subtitle ? { subtitle } : {}),
        ...(tags.length > 0 ? { tags } : {}),
        ...(updatedDate ? { updatedDate } : {}),
      }
      byRel.set(relativePath, item)
      all.push(item)

      const bucket = byRoot.get(root) ?? { count: 0 }
      bucket.count += 1
      if (updatedDate && (!bucket.latestDate || updatedDate > bucket.latestDate)) {
        bucket.latestDate = updatedDate
      }
      byRoot.set(root, bucket)
    }
  }

  const snapshot: StoreSnapshot = { version: store.version, base, byRel, byRoot, all }
  storeCache.set(store, snapshot)
  return snapshot
}

/** Count visible subdirectories and markdown files directly inside one folder (never recursive). */
async function countDirectItems(dir: string): Promise<number> {
  let count = 0
  try {
    for await (const entry of readDir(dir)) {
      if (entry.name.startsWith('.')) continue
      if (entry.isDirectory || (entry.isFile && path.extname(entry.name).toLowerCase() === '.md')) count += 1
    }
  } catch {
    return 0
  }
  return count
}

/** Shorten a notebook root path with `~/` when inside the user's home directory. */
export function shortNotebookPath(dir: string, home = os.homedir()): string {
  const resolved = path.resolve(dir)
  const resolvedHome = path.resolve(home)
  if (resolved === resolvedHome) return '~'
  if (resolved.startsWith(`${resolvedHome}${path.sep}`)) {
    return `~/${resolved.slice(resolvedHome.length + 1).replaceAll(path.sep, '/')}`
  }
  return resolved
}

/** Enrich one directory listing's entries with titles, tags, direct item counts, and mtimes. */
export async function enrichEntries(
  entries: ExplorerEntry[],
  options: ExplorerRoutesOptions,
): Promise<ExplorerEntry[]> {
  const base = path.resolve(options.markdownBaseDir)
  const store = options.store?.() ?? null
  const snap = store ? snapshotStore(store, base, options.markdownDirs) : null

  return Promise.all(
    entries.map(async (entry): Promise<ExplorerEntry> => {
      const fullPath = path.join(base, entry.path)
      const info = await stat(fullPath).catch(() => null)
      const updatedAt = info ? Math.round(info.mtimeMs) : undefined

      if (entry.kind === 'dir') {
        const itemCount = await countDirectItems(fullPath)
        const rootStats = !entry.path.includes('/') ? snap?.byRoot.get(entry.path) : undefined
        return {
          ...entry,
          itemCount,
          ...(updatedAt !== undefined ? { updatedAt } : {}),
          ...(rootStats?.latestDate ? { updatedDate: rootStats.latestDate } : {}),
        }
      }

      const indexed = snap?.byRel.get(entry.path)
      return {
        ...entry,
        ...(indexed?.title ? { title: indexed.title } : {}),
        ...(indexed?.subtitle ? { subtitle: indexed.subtitle } : {}),
        ...(indexed?.tags ? { tags: indexed.tags } : {}),
        ...(updatedAt !== undefined ? { updatedAt } : {}),
        ...(indexed?.updatedDate ? { updatedDate: indexed.updatedDate } : {}),
      }
    }),
  )
}

/** Build the `/explorer` root overview: unified folders + recently updated notes. */
export async function buildExplorerOverview(
  rootEntries: ExplorerEntry[],
  options: ExplorerRoutesOptions,
  canReveal: boolean,
): Promise<ExplorerOverview> {
  const base = path.resolve(options.markdownBaseDir)
  const store = options.store?.() ?? null
  const snap = store ? snapshotStore(store, base, options.markdownDirs) : null

  const folders: ExplorerOverviewFolder[] = await Promise.all(
    rootEntries.map(async (entry) => {
      const fullPath = path.join(base, entry.path)
      const [info, directCount] = await Promise.all([
        stat(fullPath).catch(() => null),
        snap?.byRoot.has(entry.path) ? Promise.resolve(0) : countDirectItems(fullPath),
      ])
      const stats = snap?.byRoot.get(entry.path)
      const updatedAt = info ? Math.round(info.mtimeMs) : undefined
      return {
        name: entry.name,
        path: entry.path,
        kind: 'dir',
        noteCount: stats ? stats.count : directCount,
        ...(updatedAt !== undefined ? { updatedAt } : {}),
        ...(stats?.latestDate ? { updatedDate: stats.latestDate } : {}),
      }
    }),
  )

  const recent = await collectRecent(snap, base)
  const totalNotes = folders.reduce((sum, folder) => sum + folder.noteCount, 0)

  return {
    notebookPath: shortNotebookPath(base),
    totalNotes,
    folders,
    recent,
    canReveal,
    revealLabel: revealLabelFor(options.platform),
  }
}

const RECENT_LIMIT = 6
const STAT_ALL_THRESHOLD = 200
const STAT_CANDIDATE_CAP = 40

async function collectRecent(snap: StoreSnapshot | null, base: string): Promise<ExplorerRecentItem[]> {
  if (!snap || snap.all.length === 0) return []
  const eligible = snap.all.filter((item) => !RECENT_SIDECAR_RE.test(item.relativePath))
  if (eligible.length === 0) return []

  // For small notebooks, stat every indexed file so brand-new undated files rank immediately.
  // For large notebooks, pre-rank by frontmatter/time date and stat only the top slice.
  const candidates =
    eligible.length <= STAT_ALL_THRESHOLD
      ? eligible
      : [...eligible]
          .sort((a, b) => (b.updatedDate ?? '').localeCompare(a.updatedDate ?? ''))
          .slice(0, STAT_CANDIDATE_CAP)

  const measured = await Promise.all(
    candidates.map(async (item) => {
      const info = await stat(item.absolute).catch(() => null)
      return { item, updatedAt: info ? Math.round(info.mtimeMs) : undefined }
    }),
  )

  measured.sort((a, b) => {
    const timeDiff = (b.updatedAt ?? 0) - (a.updatedAt ?? 0)
    if (timeDiff !== 0) return timeDiff
    const dateDiff = (b.item.updatedDate ?? '').localeCompare(a.item.updatedDate ?? '')
    if (dateDiff !== 0) return dateDiff
    return a.item.relativePath.localeCompare(b.item.relativePath)
  })

  return measured.slice(0, RECENT_LIMIT).map(({ item, updatedAt }) => {
    const parent = path.posix.dirname(item.relativePath)
    return {
      path: item.relativePath,
      name: path.basename(item.relativePath),
      title: item.title,
      folder: parent === '.' ? shortNotebookPath(base) : parent.split('/').join(' / '),
      ...(updatedAt !== undefined ? { updatedAt } : {}),
      ...(item.updatedDate ? { updatedDate: item.updatedDate } : {}),
    }
  })
}

function stampNow(clock?: () => ZonedDateTime | null): { ymd: string; stamp: string } {
  const custom = clock?.()
  if (custom) {
    const ymd = custom.date
    const [h = '00', m = '00'] = custom.time.split(':')
    const sec = String(Math.floor(custom.epochMilliseconds / 1000) % 60).padStart(2, '0')
    return { ymd, stamp: `${ymd}_${h.padStart(2, '0')}${m.padStart(2, '0')}${sec}` }
  }
  const now = Temporal.Now.plainDateTimeISO()
  const ymd = `${now.year}-${String(now.month).padStart(2, '0')}-${String(now.day).padStart(2, '0')}`
  const hhmmss = `${String(now.hour).padStart(2, '0')}${String(now.minute).padStart(2, '0')}${String(now.second).padStart(2, '0')}`
  return { ymd, stamp: `${ymd}_${hhmmss}` }
}

/** Create a new Markdown note atomically inside `dir` with `YYYY-MM-DD_HHMMSS_Title.md`. */
export async function createNoteFile(
  dir: string,
  base: string,
  rawTitle: string,
  clock?: () => ZonedDateTime | null,
): Promise<{ path: string; name: string; title: string }> {
  const title = rawTitle.replace(/\s+/g, ' ').trim()
  const { ymd, stamp } = stampNow(clock)
  const slug = slugify(title, { preserveCase: true, suggestedLength: 60 }) || 'Note'
  const frontmatter = stringifyYaml({ title, created: ymd }).trimEnd()
  const content = `---\n${frontmatter}\n---\n\n# ${title}\n\n`

  for (let suffix = 1; suffix <= 99; suffix++) {
    const name = suffix === 1 ? `${stamp}_${slug}.md` : `${stamp}_${slug}-${suffix}.md`
    const target = path.join(dir, name)
    try {
      const handle = await open(target, 'wx')
      try {
        await handle.writeFile(content, 'utf8')
      } finally {
        await handle.close()
      }
      return { path: toNotebookRelativePath(base, target), name, title }
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'EEXIST') continue
      throw err
    }
  }

  throw new Error('Could not find an unused filename for this note.')
}

/** Open a validated folder directly in Finder on macOS, or reveal a file/folder cross-platform. */
export async function revealExplorerTarget(
  target: string,
  isDirectory: boolean,
  options: Pick<ExplorerRoutesOptions, 'reveal' | 'platform'>,
): Promise<{ ok: true; label: string } | { ok: false; message: string }> {
  if (options.reveal) return options.reveal(target)
  const platform = options.platform ?? process.platform
  const label = revealLabelFor(platform)
  if (isDirectory && platform === 'darwin') {
    const res = await runExecutable('open', [target]).catch((err) => ({
      success: false,
      code: 1,
      stdout: '',
      stderr: err instanceof Error ? err.message : String(err),
    }))
    return res.success ? { ok: true, label } : { ok: false, message: res.stderr.trim() || `Could not open ${label}.` }
  }
  return showInFileManager(target, { platform })
}
