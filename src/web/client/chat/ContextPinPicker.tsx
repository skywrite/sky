/**
 * Fuzzy notebook file picker for pinning any document directly into Chat context.
 * Uses `/search/_api` (full notebook index covering projects, sub-files, people,
 * meetings, messages, goals, decisions, and notes) and also accepts a raw
 * notebook-relative `.md` path on Enter when typed directly.
 */

import { type KeyboardEvent, useEffect, useRef, useState } from 'react'
import type { LinkKind } from '../../../service/handler/links/types.ts'
import type { SearchKind, SearchResponse, SearchResult } from '../../../service/handler/search/types.ts'
import { LinkIcon } from '../links/linkIcon.tsx'

const DEBOUNCE_MS = 80
const SHORT_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

function shortDate(ymd: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(ymd)
  if (!m) return ymd
  return `${SHORT_MONTHS[Number(m[2]) - 1] ?? m[2]} ${Number(m[3])}`
}

function linkKindOf(kind: SearchKind): LinkKind {
  switch (kind) {
    case 'person':
    case 'org':
    case 'place':
    case 'day':
    case 'project':
    case 'meeting':
    case 'video':
    case 'chat':
    case 'message':
    case 'journal':
    case 'note':
    case 'library':
      return kind
    default:
      return 'note'
  }
}

function itemCaption(item: SearchResult): string {
  if (item.date) return shortDate(item.date)
  if (item.subtitle) return item.subtitle
  return item.kind === 'org' ? 'Org' : item.kind.charAt(0).toUpperCase() + item.kind.slice(1)
}

export function ContextPinPicker({
  excludePaths,
  disabled = false,
  onPin,
  onClose,
}: {
  excludePaths: ReadonlySet<string>
  disabled?: boolean
  onPin: (relPath: string) => Promise<void> | void
  onClose: () => void
}) {
  const [query, setQuery] = useState('')
  const [items, setItems] = useState<SearchResult[]>([])
  const [loading, setLoading] = useState(true)
  const [active, setActive] = useState(0)
  const inputRef = useRef<HTMLInputElement>(null)
  const rootRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    inputRef.current?.focus()
  }, [])

  // Close when clicking outside the picker popover.
  useEffect(() => {
    const onPointer = (event: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(event.target as Node)) onClose()
    }
    document.addEventListener('mousedown', onPointer)
    return () => document.removeEventListener('mousedown', onPointer)
  }, [onClose])

  useEffect(() => {
    const controller = new AbortController()
    const timer = setTimeout(() => {
      setLoading(true)
      const params = new URLSearchParams({ limit: '16' })
      if (query.trim()) params.set('q', query.trim())
      fetch(`/search/_api?${params.toString()}`, { signal: controller.signal })
        .then(async (r) => {
          if (!r.ok) return setItems([])
          const data = (await r.json()) as SearchResponse
          const filtered = (data.results ?? [])
            .filter((item) => Boolean(item.relativePath) && !excludePaths.has(item.relativePath))
            .slice(0, 12)
          setItems(filtered)
          setActive(0)
        })
        .catch(() => {
          if (!controller.signal.aborted) setItems([])
        })
        .finally(() => {
          if (!controller.signal.aborted) setLoading(false)
        })
    }, DEBOUNCE_MS)

    return () => {
      clearTimeout(timer)
      controller.abort()
    }
  }, [query, excludePaths])

  const choose = (relPath: string) => {
    if (disabled) return
    void Promise.resolve(onPin(relPath)).then(() => onClose())
  }

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      onClose()
      return
    }
    if (event.key === 'ArrowDown') {
      event.preventDefault()
      setActive((i) => (items.length > 0 ? (i + 1) % items.length : 0))
      return
    }
    if (event.key === 'ArrowUp') {
      event.preventDefault()
      setActive((i) => (items.length > 0 ? (i - 1 + items.length) % items.length : 0))
      return
    }
    if (event.key === 'Enter') {
      event.preventDefault()
      const selected = items[active]
      if (selected) {
        choose(selected.relativePath)
      } else if (query.trim()) {
        // Fallback: allow pinning a typed relative path directly.
        choose(query.trim())
      }
    }
  }

  const trimmed = query.trim()

  return (
    <div ref={rootRef} className="sky-ctx-picker" role="region" aria-label="Pin a notebook file">
      <input
        ref={inputRef}
        type="text"
        className="sky-ctx-picker-input"
        value={query}
        disabled={disabled}
        onChange={(e) => setQuery(e.currentTarget.value)}
        onKeyDown={onKeyDown}
        placeholder="Search people, projects, notes, or type a path…"
        aria-label="Search notebook files to pin"
      />
      <div className="sky-ctx-picker-group">{trimmed ? 'Search Results' : 'Recent'}</div>
      <div className="sky-ctx-picker-list" role="listbox" aria-label="Matching notebook files">
        {loading && items.length === 0 ? (
          <div className="sky-ctx-picker-empty">Searching notebook…</div>
        ) : items.length === 0 ? (
          trimmed ? (
            <button type="button" className="sky-ctx-picker-opt" onClick={() => choose(trimmed)}>
              <span className="sky-ctx-picker-title">Pin path “{trimmed}”</span>
              <span className="sky-ctx-picker-meta">Enter</span>
            </button>
          ) : (
            <div className="sky-ctx-picker-empty">Type a title, person, project, or file path.</div>
          )
        ) : (
          items.map((item, idx) => (
            <button
              key={item.relativePath}
              type="button"
              role="option"
              aria-selected={idx === active}
              className="sky-ctx-picker-opt"
              data-active={idx === active || undefined}
              onMouseEnter={() => setActive(idx)}
              onClick={() => choose(item.relativePath)}
            >
              <LinkIcon kind={linkKindOf(item.kind)} />
              <span className="sky-ctx-picker-title">{item.title}</span>
              <span className="sky-ctx-picker-meta">{itemCaption(item)}</span>
            </button>
          ))
        )}
      </div>
    </div>
  )
}
