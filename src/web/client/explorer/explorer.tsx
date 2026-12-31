import { ActionIcon, Button, FileButton, Menu, Tooltip } from '@mantine/core'
import {
  type CSSProperties,
  Fragment,
  type MouseEvent,
  type RefObject,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react'
import { flushSync } from 'react-dom'
import type { ExplorerEntry, ExplorerListing, ExplorerOverview } from '../../../service/handler/explorer/mod.ts'
import { type AttachmentOrigin, isMessageDocumentPath, isVisualMediaName } from '../attachments/mediaTypes.ts'
import { type MediaRenameResult, MediaViewer } from '../attachments/MediaViewer.tsx'
import { stageChatDraft } from '../chat/chatDraft.ts'
import { highlightCodeBlocks } from '../editor/wysiwyg/highlight.ts'
import { type EditorHandle, type EditorStatusKind, mountEditor } from '../editor/wysiwyg/mod.ts'
import { ExtensionFileActions } from '../extensions/extensions.tsx'
import { IdentityLine } from '../frontmatter/Identity.tsx'
import { readAttachmentEntries, updateAttachmentMetadata } from '../frontmatter/model.ts'
import { useOutline } from '../frontmatter/outline.ts'
import { DocumentRail } from '../frontmatter/Rail.tsx'
import { useFrontmatter } from '../frontmatter/useFrontmatter.ts'
import { AUDIO_IMPORT_ACCEPT, useFileDrop } from '../import/import.tsx'
import type { FileRemoval } from '../lib/useFileRemoval.ts'
import { referenceApi } from '../made/reference/api.ts'
import { readReferences } from '../made/reference/list.ts'
import { inPlace } from '../shell/inPlace.ts'
import { useRail } from '../shell/rail.ts'
import { RailToggle } from '../shell/railToggle.tsx'
import { DirectoryView } from './DirectoryView.tsx'
import { TOAST_MS, useDirChanges } from './explorerDelete.tsx'
import { FindBox, type FindRequest, ReplacedToast } from './explorerFind.tsx'
import { ExplorerIcon } from './ExplorerIcons.tsx'
import { ExplorerOverviewView } from './ExplorerOverview.tsx'
import { folderMetaOf } from './folderMeta.ts'
import { chatAboutMessage, explorerFileOf, fileHref, resolvePath } from './routes.ts'

export type { ExplorerEntry }
export { chatAboutMessage, explorerFileOf, fileHref, resolvePath }

/**
 * The explorer. The sidebar is the tree — a directory lists itself when
 * opened, never the whole notebook at once — and the column is the page
 * open in it: `/explorer` is the Notebook Overview (recently updated notes +
 * unified folder cards), `/explorer/<dir>` is a structured directory browser,
 * and `/explorer/<file>.md` is that file rendered to read (or edit in place).
 */

export interface ExplorerDoc {
  path: string
  frontmatter: string
  html: string
  version: number
  /** The day a document under time/ belongs to, `YYYY-MM-DD` */
  day?: string
}

/** The directories above a file, outermost first: `a/b/c.md` → `a`, `a/b`. */
function ancestorsOf(file: string): string[] {
  const parts = file.split('/').filter(Boolean).slice(0, -1)
  return parts.map((_, i) => parts.slice(0, i + 1).join('/'))
}

/** The directory a file sits in: `a/b/c.md` → `a/b`; '' at the roots. */
function parentOf(file: string): string {
  return file.split('/').slice(0, -1).join('/')
}

function encodeSegments(file: string): string {
  return file.split('/').map(encodeURIComponent).join('/')
}

/** What the tree knows about a directory: not yet, on its way, gone, or its entries. */
type Known = 'loading' | 'missing' | ExplorerEntry[]

function treeEntryLabel(entry: ExplorerEntry): string {
  if (entry.kind === 'dir') return entry.name
  return entry.title || entry.name.replace(/\.md$/i, '')
}

function branchHasMatch(entry: ExplorerEntry, dirs: Record<string, Known>, query: string): boolean {
  const label = treeEntryLabel(entry).toLowerCase()
  if (label.includes(query) || entry.name.toLowerCase().includes(query) || entry.path.toLowerCase().includes(query)) {
    return true
  }
  if (entry.kind !== 'dir') return false
  const children = dirs[entry.path]
  if (!Array.isArray(children)) return false
  return children.some((child) => branchHasMatch(child, dirs, query))
}

// -----------------------------------------------------------------------------
// The tree
// -----------------------------------------------------------------------------

export function Tree({ file, onOpen }: { file: string; onOpen: (path: string) => void }) {
  const [dirs, setDirs] = useState<Record<string, Known>>({})
  const [open, setOpen] = useState<Set<string>>(() => new Set(ancestorsOf(file)))
  const [filter, setFilter] = useState('')
  const asked = useRef(new Set<string>())

  const list = useCallback((dir: string) => {
    const query = dir ? `?path=${encodeURIComponent(dir)}&meta=1` : '?meta=1'
    fetch(`/explorer/_api/dir${query}`)
      .then(async (r) => (r.ok ? ((await r.json()) as ExplorerListing).entries : 'missing'))
      .catch((): Known => 'missing')
      .then((known) => setDirs((prev) => ({ ...prev, [dir]: known })))
  }, [])

  // Each directory is listed once, the first time it is needed…
  const load = useCallback(
    (dir: string) => {
      if (asked.current.has(dir)) return
      asked.current.add(dir)
      setDirs((prev) => ({ ...prev, [dir]: 'loading' }))
      list(dir)
    },
    [list],
  )

  // …and again, in place, when a file was created, deleted from it, or put back.
  useDirChanges(
    useCallback(
      (dir: string) => {
        if (asked.current.has(dir)) list(dir)
      },
      [list],
    ),
  )

  useEffect(() => load(''), [load])

  // The open file or folder's branch unfolds down to it.
  useEffect(() => {
    const above = ancestorsOf(file)
    if (above.length === 0) return
    setOpen((prev) => new Set([...prev, ...above]))
    for (const dir of above) load(dir)
  }, [file, load])

  // …and its row comes into view once the branch has loaded — once per path, not on every listing.
  const shown = useRef('')
  useEffect(() => {
    if (!file || shown.current === file) return
    const row = document.querySelector<HTMLElement>('.sky-tree-row[data-active="true"]')
    if (!row) return
    shown.current = file
    row.scrollIntoView({ block: 'nearest' })
  }, [file, dirs])

  const toggle = (dir: string) => {
    setOpen((prev) => {
      const next = new Set(prev)
      if (next.has(dir)) next.delete(dir)
      else next.add(dir)
      return next
    })
    load(dir)
  }

  const openDir = (dir: string) => {
    setOpen((prev) => new Set([...prev, dir]))
    load(dir)
    onOpen(dir)
  }

  const collapseAll = () => setOpen(new Set())
  const query = filter.trim().toLowerCase()

  return (
    <div className="sky-tree-panel">
      <div className="sky-tree-head">
        <a
          className="sky-side-label sky-tree-head-link"
          href="/explorer"
          aria-current={file === '' ? 'page' : undefined}
          onClick={(event) => inPlace(event, () => onOpen(''))}
        >
          Explorer
        </a>
        {open.size > 0 && (
          <Tooltip label="Collapse all folders" events={{ hover: true, focus: true, touch: false }}>
            <button type="button" className="sky-tree-head-btn" aria-label="Collapse all folders" onClick={collapseAll}>
              <ExplorerIcon name="collapse" size={14} />
            </button>
          </Tooltip>
        )}
      </div>

      <label className="sky-tree-filter">
        <ExplorerIcon name="search" size={14} />
        <input
          type="text"
          placeholder="Filter tree…"
          aria-label="Filter folder tree"
          value={filter}
          onChange={(event) => setFilter(event.currentTarget.value)}
        />
        {filter && (
          <button
            type="button"
            className="sky-tree-filter-clear"
            aria-label="Clear tree filter"
            onClick={() => setFilter('')}
          >
            ×
          </button>
        )}
      </label>

      <div className="sky-tree">
        <Rows
          dir=""
          dirs={dirs}
          open={open}
          file={file}
          query={query}
          toggle={toggle}
          onOpenDir={openDir}
          onOpenFile={onOpen}
        />
      </div>
    </div>
  )
}

function Rows({
  dir,
  dirs,
  open,
  file,
  query,
  toggle,
  onOpenDir,
  onOpenFile,
}: {
  dir: string
  dirs: Record<string, Known>
  open: Set<string>
  file: string
  query: string
  toggle: (dir: string) => void
  onOpenDir: (dir: string) => void
  onOpenFile: (path: string) => void
}) {
  const known = dirs[dir]
  if (known === undefined || known === 'loading') {
    return <div className="sky-tree-note">…</div>
  }
  if (known === 'missing') {
    return <div className="sky-tree-note">Not there</div>
  }
  const visible = query ? known.filter((entry) => branchHasMatch(entry, dirs, query)) : known
  if (visible.length === 0) {
    return <div className="sky-tree-note">{query ? 'No matches' : 'Empty'}</div>
  }
  return (
    <>
      {visible.map((entry) => {
        if (entry.kind === 'dir') {
          const isOpen = open.has(entry.path) || Boolean(query && Array.isArray(dirs[entry.path]))
          return (
            <div key={entry.path} className="sky-tree-branch">
              <div
                className="sky-tree-row"
                data-kind="dir"
                data-open={isOpen}
                data-active={entry.path === file}
                data-branch={file.startsWith(`${entry.path}/`)}
              >
                <button
                  type="button"
                  className="sky-tree-toggle"
                  aria-label={`${isOpen ? 'Collapse' : 'Expand'} ${entry.name}`}
                  aria-expanded={isOpen}
                  onClick={() => toggle(entry.path)}
                >
                  <ExplorerIcon name="chevronRight" size={13} className="sky-tree-chev" />
                </button>
                <a
                  className="sky-tree-link"
                  href={fileHref(entry.path)}
                  aria-current={entry.path === file ? 'page' : undefined}
                  title={entry.path}
                  onClick={(event) => inPlace(event, () => onOpenDir(entry.path))}
                >
                  <ExplorerIcon name="folder" size={15} className="sky-tree-icon" />
                  <span className="sky-tree-name">{entry.name}</span>
                </a>
              </div>
              {isOpen && (
                <div className="sky-tree-children">
                  <Rows
                    dir={entry.path}
                    dirs={dirs}
                    open={open}
                    file={file}
                    query={query}
                    toggle={toggle}
                    onOpenDir={onOpenDir}
                    onOpenFile={onOpenFile}
                  />
                </div>
              )}
            </div>
          )
        }
        const label = treeEntryLabel(entry)
        return (
          <div key={entry.path} className="sky-tree-row" data-kind="file" data-active={entry.path === file}>
            <span className="sky-tree-spacer" aria-hidden="true" />
            <a
              className="sky-tree-link"
              href={fileHref(entry.path)}
              aria-current={entry.path === file ? 'page' : undefined}
              title={entry.path}
              onClick={(event) => inPlace(event, () => onOpenFile(entry.path))}
            >
              <ExplorerIcon name="file" size={15} className="sky-tree-icon" />
              <span className="sky-tree-name">{label}</span>
            </a>
          </div>
        )
      })}
    </>
  )
}

// -----------------------------------------------------------------------------
// The file
// -----------------------------------------------------------------------------

const POLL_MS = 4000

/**
 * What the path names — root overview, a directory listed, or a file rendered —
 * read once and re-read whenever it changes on disk: a save or a new capture from
 * the terminal or another session shows up here within seconds, in place.
 */
function useDoc(
  file: string,
  paused: boolean,
  refreshSeq = 0,
): { doc: ExplorerDoc | null; listing: ExplorerListing | null; overview: ExplorerOverview | null; missing: boolean } {
  const [doc, setDoc] = useState<ExplorerDoc | null>(null)
  const [listing, setListing] = useState<ExplorerListing | null>(null)
  const [overview, setOverview] = useState<ExplorerOverview | null>(null)
  const [missing, setMissing] = useState(false)
  useEffect(() => {
    // While the editor has the file it does the watching; when it hands back, this reads afresh.
    if (paused) return
    setMissing(false)
    let alive = true
    let shown: 'doc' | 'dir' | 'overview' | null = null
    let version: number | null = null
    let listed = ''
    let overviewSnap = ''
    const read = async (): Promise<ExplorerDoc | null> => {
      try {
        const r = await fetch(`/explorer/_api/doc?path=${encodeURIComponent(file)}`)
        return r.ok ? ((await r.json()) as ExplorerDoc) : null
      } catch {
        return null
      }
    }
    const list = async (): Promise<ExplorerListing | null> => {
      try {
        const query = file ? `?path=${encodeURIComponent(file)}&meta=1` : '?meta=1'
        const r = await fetch(`/explorer/_api/dir${query}`)
        return r.ok ? ((await r.json()) as ExplorerListing) : null
      } catch {
        return null
      }
    }
    const readOverview = async (): Promise<ExplorerOverview | null> => {
      try {
        const r = await fetch('/explorer/_api/overview')
        return r.ok ? ((await r.json()) as ExplorerOverview) : null
      } catch {
        return null
      }
    }
    const showDoc = (body: ExplorerDoc) => {
      shown = 'doc'
      version = body.version
      setDoc(body)
      setListing(null)
      setOverview(null)
      setMissing(false)
    }
    const showDir = (body: ExplorerListing) => {
      shown = 'dir'
      listed = JSON.stringify(body.entries)
      setListing(body)
      setDoc(null)
      setOverview(null)
      setMissing(false)
    }
    const showOverview = (body: ExplorerOverview) => {
      shown = 'overview'
      overviewSnap = JSON.stringify(body)
      setOverview(body)
      setDoc(null)
      setListing(null)
      setMissing(false)
    }
    // Root `''` loads the Notebook Overview; a non-empty path is tried as a file first, then as a directory.
    // The last page stays on screen until this one arrives — no blank in between.
    const resolve = async () => {
      if (!file) {
        const next = await readOverview()
        if (!alive) return
        if (next) return showOverview(next)
        const dir = await list()
        if (!alive) return
        if (dir) showDir(dir)
        return
      }
      const body = await read()
      if (!alive) return
      if (body) return showDoc(body)
      const dir = await list()
      if (!alive) return
      if (dir) showDir(dir)
      else setMissing(true)
    }
    void resolve()
    const timer = window.setInterval(async () => {
      if (shown === 'doc') {
        try {
          const r = await fetch(`/docs/_api/content/${encodeSegments(file)}?meta=1`)
          if (!r.ok || !alive) return
          const meta = (await r.json()) as { version: number }
          if (meta.version === version) return
          const body = await read()
          if (alive && body) showDoc(body)
        } catch {
          // The next tick tries again.
        }
      } else if (shown === 'overview') {
        const next = await readOverview()
        if (alive && next && JSON.stringify(next) !== overviewSnap) showOverview(next)
      } else if (shown === 'dir') {
        const dir = await list()
        if (alive && dir && JSON.stringify(dir.entries) !== listed) showDir(dir)
      } else {
        // Nothing there yet — it may appear.
        await resolve()
      }
    }, POLL_MS)
    return () => {
      alive = false
      window.clearInterval(timer)
    }
  }, [file, paused, refreshSeq])
  return { doc, listing, overview, missing }
}

// The reader's text size, kept across files and visits.
const SCALE_KEY = 'sky-doc-scale'
const SCALE_MIN = 0.8
const SCALE_MAX = 1.4
const SCALE_STEP = 0.1

function clampScale(value: number): number {
  return Math.min(SCALE_MAX, Math.max(SCALE_MIN, Math.round(value * 10) / 10))
}

export function useDocScale(): [number, (next: number) => void] {
  const [scale, setScale] = useState(() => {
    try {
      const stored = Number.parseFloat(localStorage.getItem(SCALE_KEY) ?? '1')
      return Number.isFinite(stored) ? clampScale(stored) : 1
    } catch {
      return 1
    }
  })
  const set = (next: number) => {
    const value = clampScale(next)
    setScale(value)
    try {
      localStorage.setItem(SCALE_KEY, String(value))
    } catch {
      // Then the size lasts for this visit only.
    }
  }
  return [scale, set]
}

/** A word in the header about what just happened, gone again after a moment. */
function useNote(): [string | null, (text: string | null, holdMs?: number) => void] {
  const [note, setNote] = useState<string | null>(null)
  const timer = useRef<number | undefined>(undefined)
  const say = useCallback((text: string | null, holdMs = 4000) => {
    window.clearTimeout(timer.current)
    setNote(text)
    if (text && Number.isFinite(holdMs)) timer.current = window.setTimeout(() => setNote(null), holdMs)
  }, [])
  useEffect(() => () => window.clearTimeout(timer.current), [])
  return [note, say]
}

type EditorStatus = { kind: EditorStatusKind | 'loading'; text: string }

/** An image source as written in a file → the URL that serves it: notebook-relative paths go through the file API. */
export function resolveImageSrc(file: string, src: string): string {
  if (/^(?:[a-z][a-z0-9+.-]*:|\/|#)/i.test(src)) return src
  const parts = file.split('/').slice(0, -1)
  for (const part of src.split('/')) {
    if (part === '..') parts.pop()
    else if (part !== '.' && part !== '') parts.push(decodeSegment(part))
  }
  const context = src.includes('/') ? `?document=${encodeURIComponent(file)}` : ''
  return `/docs/_api/file/${parts.map(encodeURIComponent).join('/')}${context}`
}

/** A path segment as written in markdown — percent-encoded or not — as the name on disk. */
function decodeSegment(part: string): string {
  try {
    return decodeURIComponent(part)
  } catch {
    return part
  }
}

/** The caret leaves the document upward: the identity line's last field takes it. */
function focusIdentityInput() {
  const inputs = document.querySelectorAll<HTMLElement>(
    '.sky-identity:not([data-readonly]) input, .sky-identity:not([data-readonly]) textarea',
  )
  inputs[inputs.length - 1]?.focus()
}

/**
 * The editor, mounted into the column for one file: the file read once, then
 * its own DOM until the file changes or editing ends. What it reports — status,
 * a conflict — goes up to the header through the hooks.
 */
function Editor({
  file,
  handle,
  closed,
  onStatus,
  onConflict,
  onFrontmatter,
}: {
  file: string
  handle: RefObject<EditorHandle | null>
  closed: RefObject<{ file: string; handle: EditorHandle } | null>
  onStatus: (status: EditorStatus) => void
  onConflict: (visible: boolean) => void
  /** The front matter as the editor holds it, or undefined while the editor is unavailable. */
  onFrontmatter: (text: string | null | undefined) => void
}) {
  const rootRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const root = rootRef.current
    if (!root) return
    let alive = true
    let mounted: EditorHandle | null = null
    onStatus({ kind: 'loading', text: 'Opening…' })
    onConflict(false)
    onFrontmatter(undefined)
    void (async () => {
      try {
        const apiPath = `/docs/_api/content/${encodeSegments(file)}`
        const r = await fetch(apiPath)
        const body = (await r.json()) as { message?: string; content: string; version: number }
        if (!r.ok) throw new Error(body.message ?? 'Could not open the file to edit')
        if (!alive) return
        mounted = mountEditor(
          root,
          {
            apiPath,
            attachPath: `/docs/_api/attach/${encodeSegments(file)}`,
            content: body.content,
            version: body.version,
            resolveImage: (src) => resolveImageSrc(file, src),
            hideFrontmatter: true,
          },
          {
            onStatus: (kind, text) => onStatus({ kind, text }),
            onConflict,
            onFrontmatter,
            onReachTop: focusIdentityInput,
          },
        )
        handle.current = mounted
        onFrontmatter(mounted.frontmatter())
        mounted.focusStart()
      } catch (err) {
        if (alive)
          onStatus({ kind: 'error', text: err instanceof Error ? err.message : 'Could not open the file to edit' })
      }
    })()
    return () => {
      alive = false
      handle.current = null
      if (mounted) closed.current = { file, handle: mounted }
      mounted?.destroy()
      onFrontmatter(undefined)
    }
  }, [file, handle, closed, onStatus, onConflict, onFrontmatter])
  return <div className="sky-doc-body sky-wysiwyg" ref={rootRef} />
}

/** Maps a rendered local image `src` back to an attachment filename relative to `docPath`, if it is visual media. */
function localInlineMediaName(docPath: string, src: string): string | null {
  const clean = src.split(/[?#]/, 1)[0] ?? ''
  if (!clean) return null
  const prefix = '/docs/_api/file/'
  let relPath = ''
  if (clean.startsWith(prefix)) {
    const raw = clean
      .slice(prefix.length)
      .split('/')
      .map((seg) => decodeSegment(seg))
      .join('/')
    const dir = parentOf(docPath)
    if (dir) {
      if (raw.startsWith(`${dir}/`)) relPath = raw.slice(dir.length + 1)
      else return null
    } else {
      relPath = raw
    }
  } else if (!/^(?:[a-z][a-z0-9+.-]*:|\/)/i.test(clean)) {
    relPath = clean
      .replace(/^\.\//, '')
      .split('/')
      .map((seg) => decodeSegment(seg))
      .join('/')
  } else {
    return null
  }
  if (!relPath || relPath.startsWith('..') || !isVisualMediaName(relPath)) return null
  return relPath
}

/** Collects local visual media filenames referenced via `<img src="...">` in rendered document HTML. */
function inlineMediaFilesOf(docPath: string, html: string | undefined): Set<string> {
  const out = new Set<string>()
  if (!docPath || !html) return out
  const imgRe = /<img\b[^>]*\bsrc="([^"]+)"/gi
  for (const match of html.matchAll(imgRe)) {
    const name = localInlineMediaName(docPath, match[1] ?? '')
    if (name) out.add(name)
  }
  return out
}

/**
 * The rendered body of a file, its code blocks colored the way the editor colors them (FEN-1).
 * The HTML goes in by hand, once per change: React re-applies `dangerouslySetInnerHTML` on every
 * render of the page, which would strip the coloring again.
 */
export function RenderedBody({ html, onImageClick }: { html: string; onImageClick?: (src: string) => void }) {
  const ref = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const root = ref.current
    if (!root) return
    root.innerHTML = html
    highlightCodeBlocks(root)
  }, [html])
  const handleClick = (event: MouseEvent<HTMLDivElement>) => {
    if (!onImageClick || event.defaultPrevented || event.button !== 0) return
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
    if (window.getSelection()?.toString()) return
    const target = event.target as Element | null
    const img = target?.closest('img')
    if (!img || img.closest('a[href]')) return
    const src = img.getAttribute('src')
    if (src) onImageClick(src)
  }
  return <div className="sky-doc-body" ref={ref} onClick={handleClick} />
}

export function DocView({
  file,
  go,
  removal,
  edit = false,
  onImportConversation,
}: {
  file: string
  go: (to: string) => void
  removal: FileRemoval
  /** Open in the editor rather than to read — `/explorer/<path>?edit`, the meeting page's Edit */
  edit?: boolean
  onImportConversation?: (files: File[], conversation: string, day?: string) => void
}) {
  // Editing is per file — turning the page ends it; navigating to `?edit` (e.g. New note) opens the editor.
  const [editingFile, setEditingFile] = useState<string | null>(edit ? file : null)
  useEffect(() => {
    if (edit && file) setEditingFile(file)
  }, [edit, file])
  const [docRefreshSeq, setDocRefreshSeq] = useState(0)
  const editing = file !== '' && editingFile === file
  const { doc, listing, overview, missing } = useDoc(file, editing, docRefreshSeq)

  // Refresh the open directory or overview immediately after creating, trashing, or undoing a file.
  useDirChanges(
    useCallback(
      (changedDir: string) => {
        if (!file || changedDir === file) setDocRefreshSeq((n) => n + 1)
      },
      [file],
    ),
  )
  const canToggleEditing = !removal.removing && file !== '' && !missing && (editing || doc?.path === file)
  const viewRef = useRef<HTMLDivElement>(null)
  const editButton = useRef<HTMLButtonElement>(null)
  const toggleEditing = useCallback(() => {
    if (!canToggleEditing) return
    // Commit a focused property field before the editor is unmounted.
    editButton.current?.focus({ preventScroll: true })
    setEditingFile((current) => (current === file ? null : file))
  }, [canToggleEditing, file])
  useEffect(() => {
    if (!canToggleEditing) return
    const shortcut = (event: KeyboardEvent) => {
      if (
        event.defaultPrevented ||
        event.isComposing ||
        !event.metaKey ||
        event.ctrlKey ||
        event.altKey ||
        event.shiftKey ||
        event.key.toLowerCase() !== 'e'
      )
        return
      if (document.querySelector('[role="dialog"]')) return
      const target = event.target
      if (
        target instanceof Element &&
        target.closest('input, textarea, select, [contenteditable]') &&
        !viewRef.current?.contains(target)
      )
        return
      event.preventDefault()
      event.stopPropagation()
      if (!event.repeat) toggleEditing()
    }
    // Explorer's mode toggle takes precedence over the editor's inline-code shortcut.
    window.addEventListener('keydown', shortcut, true)
    return () => window.removeEventListener('keydown', shortcut, true)
  }, [canToggleEditing, toggleEditing])
  const [scale, setScale] = useDocScale()
  const [note, say] = useNote()
  const [exporting, setExporting] = useState(false)
  const [status, setStatus] = useState<EditorStatus | null>(null)
  const [conflict, setConflict] = useState(false)
  const editor = useRef<EditorHandle | null>(null)
  const closedEditor = useRef<{ file: string; handle: EditorHandle } | null>(null)
  const scrollRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    scrollRef.current?.scrollTo(0, 0)
  }, [doc?.path, listing?.path, overview?.notebookPath])

  // Find and replace, wherever a file is open: ⌘F finds, ⌥⌘F replaces too, and the ⋯ menu offers it
  // to anyone who doesn't know the keys.
  const [findRequest, setFindRequest] = useState<FindRequest | null>(null)
  const openFind = useCallback((replace: boolean) => {
    setFindRequest((previous) => ({ seq: (previous?.seq ?? 0) + 1, replace }))
  }, [])
  useEffect(() => {
    if (!canToggleEditing) return
    const shortcut = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || !event.metaKey || event.ctrlKey || event.shiftKey) return
      // ⌥ turns the key into ƒ on a Mac; the physical key is still F.
      if (event.code !== 'KeyF' && event.key.toLowerCase() !== 'f') return
      if (document.querySelector('[role="dialog"]')) return
      event.preventDefault()
      event.stopPropagation()
      openFind(event.altKey)
    }
    // Ahead of the browser's own find, which cannot replace.
    window.addEventListener('keydown', shortcut, true)
    return () => window.removeEventListener('keydown', shortcut, true)
  }, [canToggleEditing, openFind])
  const startEditing = useCallback(() => {
    if (!editing) toggleEditing()
  }, [editing, toggleEditing])
  const [replaced, setReplaced] = useState<{ key: number; text: string } | null>(null)
  useEffect(() => {
    if (!replaced) return
    const timer = window.setTimeout(() => setReplaced(null), TOAST_MS)
    return () => window.clearTimeout(timer)
  }, [replaced])
  // Null is a loaded file without front matter. Undefined means the editor can't accept changes yet.
  const [editFrontmatter, setEditFrontmatter] = useState<string | null>()
  const canEditFrontmatter = editing && editFrontmatter !== undefined
  const frontmatterText = canEditFrontmatter ? editFrontmatter : (doc?.frontmatter ?? null)
  const frontmatter = useFrontmatter(
    frontmatterText,
    file,
    canEditFrontmatter
      ? (text) => {
          editor.current?.setFrontmatter(text)
          setEditFrontmatter(text)
        }
      : undefined,
  )
  const [viewerFile, setViewerFile] = useState<string | null>(null)
  useEffect(() => {
    setViewerFile(null)
  }, [file])
  const attachmentEntries = useMemo(() => readAttachmentEntries(frontmatter.body), [frontmatter.body])
  const visualEntries = useMemo(
    () => attachmentEntries.filter((entry) => isVisualMediaName(entry.file)),
    [attachmentEntries],
  )
  const viewerItems = useMemo(() => {
    if (!viewerFile || visualEntries.some((entry) => entry.file === viewerFile)) return visualEntries
    return [...visualEntries, { file: viewerFile, rel: [], caption: '' }]
  }, [visualEntries, viewerFile])
  const viewerOrigin: AttachmentOrigin = isMessageDocumentPath(file)
    ? 'message'
    : viewerFile && !visualEntries.some((entry) => entry.file === viewerFile)
      ? 'inline'
      : 'attached'
  const inlineFiles = useMemo(() => inlineMediaFilesOf(file, doc?.html), [file, doc?.html])
  const openInlineImage = useCallback(
    (src: string) => {
      const name = localInlineMediaName(file, src)
      if (name) setViewerFile(name)
    },
    [file],
  )
  const beforeRename = useCallback(async () => {
    await editor.current?.savePending()
  }, [])
  const handleRenamed = useCallback(
    (result: MediaRenameResult) => {
      if (result.frontmatter !== undefined) frontmatter.adopt(result.frontmatter)
      if (editing) editor.current?.reload()
      else setDocRefreshSeq((n) => n + 1)
      setViewerFile((cur) => (cur === result.oldFile ? result.newFile : cur))
    },
    [editing, frontmatter],
  )
  const { open: railOpen, toggle: toggleRail } = useRail(file)
  const canAddAudio = Boolean(
    !editing &&
    doc?.path === file &&
    onImportConversation &&
    frontmatter.rows.some((row) => row.key === 'medium' && row.value === 'iMessage Audio'),
  )
  const addAudio = (files: File[]) => onImportConversation?.(files, file, doc?.day)
  const audioDrop = useFileDrop(canAddAudio, addAudio)
  const outline = useOutline(scrollRef, [doc?.path, doc?.html, editing])
  const segments = file.split('/').filter(Boolean)
  const name = segments[segments.length - 1]
  const titleRow = frontmatter.rows.find(
    (row) => ['summary', 'title', 'name'].includes(row.key) && typeof row.value === 'string' && row.value.trim(),
  )
  const isTopLevelDir = Boolean(listing && segments.length === 1 && name)
  const title =
    (doc?.path === file || canEditFrontmatter) && titleRow
      ? String(titleRow.value)
      : isTopLevelDir && name
        ? folderMetaOf(name).label
        : name?.replace(/\.md$/i, '').replaceAll('-', ' ') || 'Explorer'
  useEffect(() => {
    if (!viewerFile) document.title = `sky · ${title}`
  }, [title, viewerFile])

  const exportPdf = async () => {
    if (exporting) return
    setExporting(true)
    say('Exporting PDF…', Number.POSITIVE_INFINITY)
    try {
      const r = await fetch(`/docs/_api/export-pdf/${encodeSegments(file)}`, { method: 'POST' })
      const body = (await r.json()) as { pdfPath?: string; message?: string }
      if (!r.ok || !body.pdfPath) throw new Error(body.message ?? 'Export failed')
      say(`PDF saved · ${body.pdfPath.split('/').pop()}`)
    } catch (err) {
      say(err instanceof Error ? err.message : 'Export failed')
    } finally {
      setExporting(false)
    }
  }

  const copyAnyPath = async (targetPath: string) => {
    try {
      await navigator.clipboard.writeText(targetPath)
      say('Path copied')
    } catch {
      say(targetPath)
    }
  }

  const copyPath = () => copyAnyPath(file)

  const revealDir = async (dirPath: string) => {
    try {
      const r = await fetch('/explorer/_api/reveal', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ path: dirPath }),
      })
      const body = (await r.json().catch(() => ({}))) as { message?: string }
      if (!r.ok) throw new Error(body.message ?? 'Could not open folder.')
    } catch (err) {
      say(err instanceof Error ? err.message : 'Could not open folder.')
    }
  }

  // A new chat with this file's link waiting in the composer; the question and Send stay the person's.
  // The thread's id is a random routing key, so the file's name stays out of the address.
  const chatAbout = () => {
    const id = crypto.randomUUID()
    const error = stageChatDraft(id, chatAboutMessage(file, outline.find((item) => item.level === 1)?.text))
    if (error) say(error)
    else go(`/thread/${id}`)
  }

  // The note stays where it is; Reference Files points at it.
  const keepForReuse = async () => {
    try {
      const { undo } = await referenceApi<{ undo: string | null }>('/keep', { note: file })
      say(undo ? 'Kept in Reference Files' : 'Already in Reference Files')
      void readReferences()
    } catch (error) {
      say((error as Error).message)
    }
  }

  const remove = () =>
    removal.remove(file, {
      after: fileHref(parentOf(file)),
      restore: fileHref(file),
      before: async () => {
        // Commit a focused property, finish every save, then unmount before the file moves.
        editButton.current?.focus({ preventScroll: true })
        // Done may already have unmounted the editor with its last save still in flight.
        const pending = editor.current ?? (closedEditor.current?.file === file ? closedEditor.current.handle : null)
        await pending?.savePending()
        flushSync(() => setEditingFile(null))
      },
    })

  const isBrowsePage = !missing && !editing && !doc

  return (
    <div
      ref={viewRef}
      className="sky-main sky-main-rail"
      data-rail={railOpen ? 'open' : 'closed'}
      inert={removal.removing || undefined}
    >
      <div className="sky-doc-column">
        {!isBrowsePage && (
          <header className="sky-head">
            {file ? (
              <span className="sky-title sky-crumbs">
                {/* When the path is too long, the directories give way first; the name stays. */}
                <span className="sky-crumb-dirs">
                  <a className="sky-crumb" href="/explorer" onClick={(event) => inPlace(event, () => go('/explorer'))}>
                    Explorer
                  </a>
                  <span className="sky-crumb-sep">/</span>
                  {segments.slice(0, -1).map((segment, i) => (
                    <Fragment key={i}>
                      <a className="sky-crumb" href={fileHref(segments.slice(0, i + 1).join('/'))}>
                        {segment}
                      </a>
                      <span className="sky-crumb-sep">/</span>
                    </Fragment>
                  ))}
                </span>
                <span className="sky-crumb-name">{name}</span>
              </span>
            ) : (
              <span className="sky-title">Explorer</span>
            )}
            {/* The buttons belong to a file; a directory's page has none. */}
            {file && !missing && (editing || doc) && (
              <nav className="sky-tabs">
                {editing && status && (
                  <span className="sky-head-count" data-state={status.kind}>
                    {status.text}
                  </span>
                )}
                {note && <span className="sky-head-count">{note}</span>}
                {editing && conflict && (
                  <>
                    <Button size="sm" variant="primary" onClick={() => editor.current?.reload()}>
                      Reload disk version
                    </Button>
                    <Button size="sm" variant="danger" onClick={() => editor.current?.overwrite()}>
                      Overwrite disk version
                    </Button>
                  </>
                )}
                {!editing && <ExtensionFileActions file={file} />}
                {canAddAudio && (
                  <FileButton onChange={addAudio} accept={AUDIO_IMPORT_ACCEPT} multiple>
                    {(props) => (
                      <Button size="sm" {...props}>
                        Add audio…
                      </Button>
                    )}
                  </FileButton>
                )}
                <Tooltip
                  label={`${editing ? 'Done' : 'Edit'} (⌘E)`}
                  events={{ hover: true, focus: true, touch: false }}
                >
                  <Button
                    ref={editButton}
                    size="sm"
                    aria-keyshortcuts="Meta+E"
                    rightSection={<kbd aria-hidden="true">⌘ E</kbd>}
                    onClick={toggleEditing}
                  >
                    {editing ? 'Done' : 'Edit'}
                  </Button>
                </Tooltip>
                {!railOpen && <RailToggle open={false} onClick={toggleRail} />}
                <Menu position="bottom-end" shadow="md" width={220}>
                  <Menu.Target>
                    <ActionIcon size="lg" aria-label="More">
                      ⋯
                    </ActionIcon>
                  </Menu.Target>
                  <Menu.Dropdown>
                    {!editing && (
                      <Menu.Item onClick={() => go('/collections?document=' + encodeURIComponent(file))}>
                        Manage collections
                      </Menu.Item>
                    )}
                    <Menu.Item
                      onClick={() => openFind(editing)}
                      rightSection={
                        <kbd className="sky-menu-kbd" aria-hidden="true">
                          ⌘ F
                        </kbd>
                      }
                    >
                      Find and replace…
                    </Menu.Item>
                    <Menu.Item onClick={chatAbout}>Chat about this…</Menu.Item>
                    {file.endsWith('.md') && <Menu.Item onClick={() => void keepForReuse()}>Keep for reuse</Menu.Item>}
                    <Menu.Divider />
                    <Menu.Label>Text size · {Math.round(scale * 100)}%</Menu.Label>
                    <Menu.Item
                      closeMenuOnClick={false}
                      disabled={scale <= SCALE_MIN}
                      onClick={() => setScale(scale - SCALE_STEP)}
                    >
                      Smaller
                    </Menu.Item>
                    <Menu.Item
                      closeMenuOnClick={false}
                      disabled={scale >= SCALE_MAX}
                      onClick={() => setScale(scale + SCALE_STEP)}
                    >
                      Larger
                    </Menu.Item>
                    {scale !== 1 && (
                      <Menu.Item closeMenuOnClick={false} onClick={() => setScale(1)}>
                        Default size
                      </Menu.Item>
                    )}
                    <Menu.Divider />
                    <Menu.Item disabled={exporting} onClick={() => void exportPdf()}>
                      Export PDF
                    </Menu.Item>
                    <Menu.Item onClick={() => void copyPath()}>Copy path</Menu.Item>
                    <Menu.Divider />
                    <Menu.Item className="sky-menu-danger" disabled={removal.removing} onClick={() => void remove()}>
                      Delete
                    </Menu.Item>
                  </Menu.Dropdown>
                </Menu>
              </nav>
            )}
          </header>
        )}

        <div
          className="sky-scroll"
          ref={scrollRef}
          data-conversation-drop={canAddAudio || undefined}
          data-dragging={audioDrop.dragging || undefined}
          {...audioDrop.handlers}
        >
          {canToggleEditing && findRequest && (
            <div className="sky-find-dock">
              <FindBox
                request={findRequest}
                editing={editing}
                editor={editor}
                scroller={scrollRef}
                onEdit={startEditing}
                onReplaced={(text) => setReplaced({ key: Date.now(), text })}
                onClose={() => setFindRequest(null)}
              />
            </div>
          )}
          {audioDrop.dragging && <div className="sky-audio-document-drop">Add to this conversation</div>}
          {missing ? (
            <div className="sky-blank">
              <p>
                There is no file at <code>{file}</code>.
              </p>
            </div>
          ) : editing ? (
            <article className="sky-doc" style={{ '--sky-doc-scale': scale } as CSSProperties}>
              <IdentityLine state={frontmatter} file={file} onLeave={() => editor.current?.focusStart()} />
              <Editor
                file={file}
                handle={editor}
                closed={closedEditor}
                onStatus={setStatus}
                onConflict={setConflict}
                onFrontmatter={setEditFrontmatter}
              />
            </article>
          ) : !file ? (
            <ExplorerOverviewView overview={overview} go={go} onReveal={revealDir} statusNote={note} />
          ) : listing ? (
            <DirectoryView
              key={listing.path}
              dir={listing.path}
              entries={listing.entries}
              canReveal={Boolean(listing.canReveal)}
              revealLabel={listing.revealLabel ?? 'Show in Finder'}
              statusNote={note}
              go={go}
              removal={removal}
              onReveal={revealDir}
              onCopyPath={copyAnyPath}
            />
          ) : doc ? (
            <article className="sky-doc" style={{ '--sky-doc-scale': scale } as CSSProperties}>
              <IdentityLine state={frontmatter} file={doc.path} />
              {doc.html ? (
                <RenderedBody html={doc.html} onImageClick={openInlineImage} />
              ) : (
                <p className="sky-doc-empty">This file is empty.</p>
              )}
            </article>
          ) : null}
        </div>
      </div>
      {file && !missing && railOpen && (editing || doc) ? (
        <DocumentRail
          state={frontmatter}
          file={file}
          day={doc?.day ?? null}
          documentTitle={title}
          inlineFiles={inlineFiles}
          viewerFile={viewerFile}
          onViewerFileChange={setViewerFile}
          renderViewer={false}
          beforeRename={beforeRename}
          onRenamed={handleRenamed}
          outline={outline}
          onToggle={toggleRail}
        />
      ) : null}
      {file && !missing && (editing || doc) ? (
        <MediaViewer
          docPath={file}
          documentTitle={title}
          items={viewerItems}
          activeFile={viewerFile}
          origin={viewerOrigin}
          resolved={frontmatter.resolved}
          onSelectFile={(next) => setViewerFile(next)}
          onClose={() => setViewerFile(null)}
          onUpdateMetadata={(target, patch) =>
            frontmatter.amend((body) => updateAttachmentMetadata(body, target, patch))
          }
          beforeRename={beforeRename}
          onRenamed={handleRenamed}
        />
      ) : null}
      {replaced && (
        <Fragment key={replaced.key}>
          <ReplacedToast
            text={replaced.text}
            onUndo={() => {
              setReplaced(null)
              editor.current?.format('undo')
            }}
          />
        </Fragment>
      )}
    </div>
  )
}
