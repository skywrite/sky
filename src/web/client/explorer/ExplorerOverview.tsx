import { Button } from '@mantine/core'
import { type MouseEvent, useEffect, useMemo, useState } from 'react'
import type { ExplorerOverview } from '../../../service/handler/explorer/mod.ts'
import { openSearch } from '../search/search.tsx'
import { inPlace } from '../shell/inPlace.ts'
import { ExplorerIcon } from './ExplorerIcons.tsx'
import { folderCountLabel, folderMetaOf, formatCount, formatUpdated, pluralize, recencyKey } from './folderMeta.ts'
import { NewNoteModal } from './NewNoteModal.tsx'
import { fileHref } from './routes.ts'

const VIEW_STORAGE_KEY = 'sky-explorer-root-view'
type RootViewMode = 'cards' | 'list'
type RootSortMode = 'name' | 'recent'

function readStoredView(): RootViewMode {
  try {
    return localStorage.getItem(VIEW_STORAGE_KEY) === 'list' ? 'list' : 'cards'
  } catch {
    return 'cards'
  }
}

export interface ExplorerOverviewProps {
  overview: ExplorerOverview | null
  go: (to: string) => void
  onReveal: (dir: string) => Promise<void>
  statusNote: string | null
}

/**
 * The `/explorer` landing screen: recently updated notes above a single unified
 * grid (or list) of every notebook folder, with live filtering and sort controls.
 */
export function ExplorerOverviewView({ overview, go, onReveal, statusNote }: ExplorerOverviewProps) {
  const [filter, setFilter] = useState('')
  const [viewMode, setViewMode] = useState<RootViewMode>(readStoredView)
  const [sortMode, setSortMode] = useState<RootSortMode>('name')
  const [newNoteOpen, setNewNoteOpen] = useState(false)

  useEffect(() => {
    document.title = 'sky · Explorer'
  }, [])

  const pickViewMode = (next: RootViewMode) => {
    setViewMode(next)
    try {
      localStorage.setItem(VIEW_STORAGE_KEY, next)
    } catch {
      // Preference lasts for this session only.
    }
  }

  const query = filter.trim().toLowerCase()

  const recent = useMemo(() => {
    if (!overview) return []
    if (!query) return overview.recent
    return overview.recent.filter(
      (item) =>
        item.title.toLowerCase().includes(query) ||
        item.folder.toLowerCase().includes(query) ||
        item.path.toLowerCase().includes(query),
    )
  }, [overview, query])

  const folders = useMemo(() => {
    if (!overview) return []
    const matched = overview.folders.filter((folder) => {
      if (!query) return true
      const meta = folderMetaOf(folder.name)
      return (
        folder.name.toLowerCase().includes(query) ||
        meta.label.toLowerCase().includes(query) ||
        meta.description.toLowerCase().includes(query)
      )
    })
    return [...matched].sort((a, b) => {
      if (sortMode === 'recent') {
        const diff = recencyKey(b.updatedAt, b.updatedDate) - recencyKey(a.updatedAt, a.updatedDate)
        if (diff !== 0) return diff
      }
      return folderMetaOf(a.name).label.localeCompare(folderMetaOf(b.name).label, undefined, {
        numeric: true,
        sensitivity: 'base',
      })
    })
  }, [overview, query, sortMode])

  const linkTo = (href: string) => (event: MouseEvent<HTMLAnchorElement>) => inPlace(event, () => go(href))

  if (!overview) {
    return (
      <div className="sky-exp-col">
        <header className="sky-exp-header">
          <div className="sky-exp-heading">
            <h1>Explorer</h1>
            <p className="sky-exp-subtitle">Loading your notebook…</p>
          </div>
        </header>
      </div>
    )
  }

  const folderChoices = overview.folders.map((folder) => folder.path)
  const isEmpty = overview.folders.length === 0

  return (
    <div className="sky-exp-col">
      <header className="sky-exp-header">
        <div className="sky-exp-heading">
          <h1>Explorer</h1>
          <p className="sky-exp-subtitle">
            <span>
              {pluralize(overview.folders.length, 'folder')}
              {overview.totalNotes > 0 ? ` · ${pluralize(overview.totalNotes, 'note')}` : ''}
            </span>
            <span className="sky-exp-path-pill">{overview.notebookPath}</span>
          </p>
        </div>

        <div className="sky-exp-actions">
          {statusNote && (
            <span className="sky-exp-status" role="status">
              {statusNote}
            </span>
          )}
          {overview.canReveal && (
            <Button
              size="sm"
              variant="secondary"
              className="sky-exp-reveal-btn"
              leftSection={<ExplorerIcon name="external" size={15} />}
              onClick={() => void onReveal('')}
            >
              {overview.revealLabel}
            </Button>
          )}
          <Button
            size="sm"
            variant="secondary"
            leftSection={<ExplorerIcon name="search" size={15} />}
            rightSection={
              <kbd className="sky-exp-kbd" aria-hidden="true">
                ⌘ K
              </kbd>
            }
            onClick={() => openSearch()}
          >
            Search
          </Button>
          {folderChoices.length > 0 && (
            <Button
              size="sm"
              variant="primary"
              leftSection={<ExplorerIcon name="plus" size={15} />}
              onClick={() => setNewNoteOpen(true)}
            >
              New note
            </Button>
          )}
        </div>
      </header>

      {isEmpty ? (
        <section className="sky-exp-empty">
          <span className="sky-exp-badge" data-tone="blue" data-size="lg">
            <ExplorerIcon name="folder" size={24} />
          </span>
          <h2>Your notebook is ready</h2>
          <p>
            Everything in Sky lives as plain Markdown files here. Start your day or create notes, and your folders will
            appear automatically as you write.
          </p>
          <div className="sky-exp-empty-actions">
            <Button component="a" href="/" variant="primary" size="sm" onClick={linkTo('/')}>
              Go to Today
            </Button>
          </div>
        </section>
      ) : (
        <>
          <div className="sky-exp-toolbar">
            <label className="sky-exp-search">
              <ExplorerIcon name="search" size={17} />
              <input
                type="text"
                placeholder="Filter folders and recent notes…"
                aria-label="Filter folders and recent notes"
                value={filter}
                onChange={(event) => setFilter(event.currentTarget.value)}
              />
              {filter && (
                <button
                  type="button"
                  className="sky-exp-search-clear"
                  aria-label="Clear filter"
                  onClick={() => setFilter('')}
                >
                  ×
                </button>
              )}
            </label>

            <div className="sky-exp-controls">
              <div className="sky-exp-segmented" role="group" aria-label="Sort folders">
                <button type="button" aria-pressed={sortMode === 'name'} onClick={() => setSortMode('name')}>
                  Name
                </button>
                <button type="button" aria-pressed={sortMode === 'recent'} onClick={() => setSortMode('recent')}>
                  Recently updated
                </button>
              </div>

              <div className="sky-exp-segmented" role="group" aria-label="Folder layout">
                <button type="button" aria-pressed={viewMode === 'cards'} onClick={() => pickViewMode('cards')}>
                  <ExplorerIcon name="grid" size={15} />
                  <span>Cards</span>
                </button>
                <button type="button" aria-pressed={viewMode === 'list'} onClick={() => pickViewMode('list')}>
                  <ExplorerIcon name="list" size={15} />
                  <span>List</span>
                </button>
              </div>
            </div>
          </div>

          {recent.length > 0 && (
            <section className="sky-exp-section" aria-label="Recently Updated">
              <div className="sky-exp-section-head">
                <h2 className="sky-exp-section-title">Recently Updated</h2>
              </div>
              <div className="sky-exp-recent-grid">
                {recent.map((item) => {
                  const href = fileHref(item.path)
                  const when = formatUpdated(item.updatedAt, item.updatedDate)
                  return (
                    <a key={item.path} className="sky-exp-recent-card" href={href} onClick={linkTo(href)}>
                      <span className="sky-exp-recent-icon">
                        <ExplorerIcon name="file" size={17} />
                      </span>
                      <span className="sky-exp-recent-copy">
                        <span className="sky-exp-recent-title">{item.title}</span>
                        <span className="sky-exp-recent-folder">{item.folder}</span>
                      </span>
                      {when && <span className="sky-exp-recent-time">{when}</span>}
                    </a>
                  )
                })}
              </div>
            </section>
          )}

          {folders.length > 0 && (
            <section className="sky-exp-section" aria-label="Folders">
              <div className="sky-exp-section-head">
                <h2 className="sky-exp-section-title">
                  Folders <span className="sky-exp-section-count">{formatCount(folders.length)}</span>
                </h2>
              </div>

              {viewMode === 'cards' ? (
                <nav className="sky-dir sky-exp-folder-grid" aria-label="Folders">
                  {folders.map((folder) => {
                    const meta = folderMetaOf(folder.name)
                    const href = fileHref(folder.path)
                    const showSlug = meta.label.toLowerCase() !== folder.name.toLowerCase()
                    const when = formatUpdated(folder.updatedAt, folder.updatedDate)
                    const countText = folderCountLabel(folder.name, folder.noteCount)
                    return (
                      <a
                        key={folder.path}
                        className="sky-exp-folder-card"
                        data-kind="dir"
                        href={href}
                        title={`${folder.path}/`}
                        onClick={linkTo(href)}
                      >
                        <span className="sky-exp-badge" data-tone={meta.tone}>
                          <ExplorerIcon name={meta.icon} size={19} />
                        </span>
                        <span className="sky-exp-folder-body">
                          <span className="sky-exp-folder-top">
                            <span className="sky-dir-row sky-exp-folder-name">{meta.label}</span>
                            {showSlug && <span className="sky-exp-slug">{folder.name}</span>}
                          </span>
                          <span className="sky-exp-folder-meta">
                            {countText}
                            {when ? ` · ${when}` : ''}
                          </span>
                        </span>
                        <ExplorerIcon name="chevronRight" size={15} className="sky-exp-chev" />
                      </a>
                    )
                  })}
                </nav>
              ) : (
                <nav className="sky-dir sky-exp-list" aria-label="Folders">
                  {folders.map((folder) => {
                    const meta = folderMetaOf(folder.name)
                    const href = fileHref(folder.path)
                    const showSlug = meta.label.toLowerCase() !== folder.name.toLowerCase()
                    const when = formatUpdated(folder.updatedAt, folder.updatedDate)
                    const countText = folderCountLabel(folder.name, folder.noteCount)
                    return (
                      <div key={folder.path} className="sky-exp-row" data-kind="dir">
                        <span className="sky-exp-badge" data-tone={meta.tone}>
                          <ExplorerIcon name={meta.icon} size={19} />
                        </span>
                        <span className="sky-exp-row-copy">
                          <span className="sky-exp-row-title-line">
                            <a
                              className="sky-dir-row sky-exp-row-link"
                              data-kind="dir"
                              href={href}
                              onClick={linkTo(href)}
                            >
                              {meta.label}
                            </a>
                            {showSlug && <span className="sky-exp-slug">{folder.name}</span>}
                          </span>
                          <span className="sky-exp-row-sub">{meta.description}</span>
                        </span>
                        <span className="sky-exp-row-meta">
                          <span>{countText}</span>
                          {when && <span className="sky-exp-row-meta-sub">{when}</span>}
                        </span>
                        <ExplorerIcon name="chevronRight" size={15} className="sky-exp-chev" />
                      </div>
                    )
                  })}
                </nav>
              )}
            </section>
          )}

          {query && recent.length === 0 && folders.length === 0 && (
            <p className="sky-exp-no-matches">
              No folders or recent notes match “{filter}”. Use{' '}
              <button type="button" className="sky-showlink" onClick={() => openSearch()}>
                Search
              </button>{' '}
              to look inside every file.
            </p>
          )}
        </>
      )}

      <NewNoteModal
        opened={newNoteOpen}
        dir=""
        folderChoices={folderChoices}
        onClose={() => setNewNoteOpen(false)}
        onCreated={go}
      />
    </div>
  )
}
