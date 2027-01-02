import { Button, Tooltip } from '@mantine/core'
import { Fragment, type MouseEvent, useMemo, useState } from 'react'
import type { ExplorerEntry } from '../../../service/handler/explorer/mod.ts'
import type { FileRemoval } from '../lib/useFileRemoval.ts'
import { inPlace } from '../shell/inPlace.ts'
import { ExplorerIcon } from './ExplorerIcons.tsx'
import { folderMetaOf, formatCount, formatUpdated, pluralize, recencyKey } from './folderMeta.ts'
import { NewNoteModal } from './NewNoteModal.tsx'
import { fileHref } from './routes.ts'

type SortMode = 'name' | 'recent'
const TIP = { hover: true, focus: true, touch: false }

export interface DirectoryViewProps {
  dir: string
  entries: ExplorerEntry[]
  canReveal: boolean
  revealLabel: string
  statusNote: string | null
  go: (to: string) => void
  removal: FileRemoval
  onReveal: (dir: string) => Promise<void>
  onCopyPath: (path: string) => Promise<void>
}

function entryDisplayName(entry: ExplorerEntry): string {
  if (entry.kind === 'dir') return entry.name
  return entry.title || entry.name.replace(/\.md$/i, '')
}

function differsFromFilename(entry: ExplorerEntry): boolean {
  if (entry.kind !== 'file' || !entry.title) return false
  const stem = entry.name.replace(/\.md$/i, '').replace(/[-_]+/g, ' ').trim().toLowerCase()
  return stem !== entry.title.trim().toLowerCase()
}

/**
 * A subfolder page (`/explorer/<dir>`): clickable breadcrumbs, folder header with
 * actions, live filter & sort bar, and structured rows for nested folders and notes.
 */
export function DirectoryView({
  dir,
  entries,
  canReveal,
  revealLabel,
  statusNote,
  go,
  removal,
  onReveal,
  onCopyPath,
}: DirectoryViewProps) {
  const [filter, setFilter] = useState('')
  const [sortMode, setSortMode] = useState<SortMode>('name')
  const [newNoteOpen, setNewNoteOpen] = useState(false)

  const segments = dir.split('/').filter(Boolean)
  const isTopLevel = segments.length === 1
  const folderName = segments[segments.length - 1] ?? dir
  const heading = isTopLevel ? folderMetaOf(folderName).label : folderName
  const query = filter.trim().toLowerCase()

  const { dirs, files, totalDirs, totalFiles } = useMemo(() => {
    const allDirs = entries.filter((entry) => entry.kind === 'dir')
    const allFiles = entries.filter((entry) => entry.kind === 'file')

    const matches = (entry: ExplorerEntry) => {
      if (!query) return true
      return (
        entry.name.toLowerCase().includes(query) ||
        (entry.title?.toLowerCase().includes(query) ?? false) ||
        (entry.subtitle?.toLowerCase().includes(query) ?? false) ||
        (entry.tags?.some((tag) => tag.toLowerCase().includes(query)) ?? false)
      )
    }

    const sortEntries = (list: ExplorerEntry[]) =>
      [...list].sort((a, b) => {
        if (sortMode === 'recent') {
          const diff = recencyKey(b.updatedAt, b.updatedDate) - recencyKey(a.updatedAt, a.updatedDate)
          if (diff !== 0) return diff
        }
        return entryDisplayName(a).localeCompare(entryDisplayName(b), undefined, {
          numeric: true,
          sensitivity: 'base',
        })
      })

    return {
      dirs: sortEntries(allDirs.filter(matches)),
      files: sortEntries(allFiles.filter(matches)),
      totalDirs: allDirs.length,
      totalFiles: allFiles.length,
    }
  }, [entries, query, sortMode])

  const summaryParts: string[] = []
  if (totalDirs > 0) summaryParts.push(pluralize(totalDirs, 'folder'))
  if (totalFiles > 0) summaryParts.push(pluralize(totalFiles, 'note'))
  const summary = summaryParts.join(' · ') || 'Empty folder'

  const linkTo = (href: string) => (event: MouseEvent<HTMLAnchorElement>) => inPlace(event, () => go(href))

  const trashEntry = (entry: ExplorerEntry) => {
    void removal.remove(entry.path, {
      after: fileHref(dir),
      restore: fileHref(entry.path),
    })
  }

  const renderRow = (entry: ExplorerEntry) => {
    const isDir = entry.kind === 'dir'
    const href = fileHref(entry.path)
    const label = entryDisplayName(entry)
    const showRawFilename = differsFromFilename(entry)
    const when = formatUpdated(entry.updatedAt, entry.updatedDate)
    const countText = isDir && entry.itemCount !== undefined ? pluralize(entry.itemCount, 'item') : ''

    return (
      <div key={entry.path} className="sky-exp-row" data-kind={entry.kind}>
        <span className="sky-exp-row-icon">
          <ExplorerIcon name={isDir ? 'folder' : 'file'} size={18} />
        </span>

        <span className="sky-exp-row-copy">
          <span className="sky-exp-row-title-line">
            <a className="sky-dir-row sky-exp-row-link" data-kind={entry.kind} href={href} onClick={linkTo(href)}>
              {label}
            </a>
            {entry.tags?.map((tag) => (
              <span key={tag} className="sky-exp-tag">
                #{tag}
              </span>
            ))}
          </span>
          {(entry.subtitle || showRawFilename) && (
            <span className="sky-exp-row-sub">
              {entry.subtitle && <span>{entry.subtitle}</span>}
              {showRawFilename && <span className="sky-exp-filename">{entry.name}</span>}
            </span>
          )}
        </span>

        {(countText || when) && (
          <span className="sky-exp-row-meta">
            <span>{isDir ? countText || when : when}</span>
            {isDir && countText && when && <span className="sky-exp-row-meta-sub">{when}</span>}
          </span>
        )}

        <span className="sky-exp-row-end">
          <Tooltip label="Copy path" events={TIP}>
            <button
              type="button"
              className="sky-exp-row-act"
              aria-label={`Copy path for ${label}`}
              onClick={() => void onCopyPath(entry.path)}
            >
              <ExplorerIcon name="copy" size={15} />
            </button>
          </Tooltip>
          {!isDir && (
            <Tooltip label="Move to Trash" events={TIP}>
              <button
                type="button"
                className="sky-exp-row-act"
                data-danger="true"
                aria-label={`Move ${label} to Trash`}
                disabled={removal.removing}
                onClick={() => trashEntry(entry)}
              >
                <ExplorerIcon name="trash" size={15} />
              </button>
            </Tooltip>
          )}
          <ExplorerIcon name="chevronRight" size={15} className="sky-exp-chev" />
        </span>
      </div>
    )
  }

  return (
    <div className="sky-exp-col">
      <nav className="sky-exp-breadcrumb" aria-label="Breadcrumb">
        <a className="sky-crumb" href="/explorer" onClick={linkTo('/explorer')}>
          Explorer
        </a>
        {segments.slice(0, -1).map((segment, index) => {
          const segHref = fileHref(segments.slice(0, index + 1).join('/'))
          return (
            <Fragment key={segHref}>
              <span className="sky-crumb-sep">/</span>
              <a className="sky-crumb" href={segHref} onClick={linkTo(segHref)}>
                {segment}
              </a>
            </Fragment>
          )
        })}
        <span className="sky-crumb-sep">/</span>
        <span className="sky-exp-crumb-current">{folderName}</span>
      </nav>

      <header className="sky-exp-header">
        <div className="sky-exp-heading">
          <h1>{heading}</h1>
          <p className="sky-exp-subtitle">
            <span>{summary}</span>
            <span className="sky-exp-path-pill">{dir}/</span>
          </p>
        </div>

        <div className="sky-exp-actions">
          {statusNote && (
            <span className="sky-exp-status" role="status">
              {statusNote}
            </span>
          )}
          {canReveal && (
            <Button
              size="sm"
              variant="secondary"
              className="sky-exp-reveal-btn"
              leftSection={<ExplorerIcon name="external" size={15} />}
              onClick={() => void onReveal(dir)}
            >
              {revealLabel}
            </Button>
          )}
          <Button
            size="sm"
            variant="primary"
            leftSection={<ExplorerIcon name="plus" size={15} />}
            onClick={() => setNewNoteOpen(true)}
          >
            New note
          </Button>
        </div>
      </header>

      {entries.length > 0 && (
        <div className="sky-exp-toolbar">
          <label className="sky-exp-search">
            <ExplorerIcon name="search" size={17} />
            <input
              type="text"
              placeholder={`Filter in ${heading}…`}
              aria-label={`Filter in ${heading}`}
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

          <div className="sky-exp-segmented" role="group" aria-label="Sort folder contents">
            <button type="button" aria-pressed={sortMode === 'name'} onClick={() => setSortMode('name')}>
              Name
            </button>
            <button type="button" aria-pressed={sortMode === 'recent'} onClick={() => setSortMode('recent')}>
              Recently updated
            </button>
          </div>
        </div>
      )}

      {entries.length === 0 ? (
        <section className="sky-exp-empty sky-dir">
          <span className="sky-exp-badge" data-tone="blue" data-size="lg">
            <ExplorerIcon name="folder" size={24} />
          </span>
          <h2>This folder is empty</h2>
          <p>Create a Markdown note here, or drop files into Sky.</p>
          <div className="sky-exp-empty-actions">
            <Button
              size="sm"
              variant="primary"
              leftSection={<ExplorerIcon name="plus" size={15} />}
              onClick={() => setNewNoteOpen(true)}
            >
              New note
            </Button>
          </div>
        </section>
      ) : dirs.length === 0 && files.length === 0 ? (
        <p className="sky-exp-no-matches">Nothing in this folder matches “{filter}”.</p>
      ) : (
        <nav className="sky-dir sky-exp-dir-sections" aria-label="Files">
          {dirs.length > 0 && (
            <section className="sky-exp-section">
              {files.length > 0 && (
                <div className="sky-exp-section-head">
                  <h2 className="sky-exp-section-title">
                    Folders <span className="sky-exp-section-count">{formatCount(dirs.length)}</span>
                  </h2>
                </div>
              )}
              <div className="sky-exp-list">{dirs.map(renderRow)}</div>
            </section>
          )}
          {files.length > 0 && (
            <section className="sky-exp-section">
              {dirs.length > 0 && (
                <div className="sky-exp-section-head">
                  <h2 className="sky-exp-section-title">
                    Notes <span className="sky-exp-section-count">{formatCount(files.length)}</span>
                  </h2>
                </div>
              )}
              <div className="sky-exp-list">{files.map(renderRow)}</div>
            </section>
          )}
        </nav>
      )}

      <NewNoteModal opened={newNoteOpen} dir={dir} onClose={() => setNewNoteOpen(false)} onCreated={go} />
    </div>
  )
}
