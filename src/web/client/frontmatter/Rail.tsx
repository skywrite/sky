/**
 * The rail beside a document: what is about it rather than part of it — tags, the documents it
 * links to and the ones that link here, its files, its outline, and the kept dates with the raw
 * YAML behind a switch. Editable in place; below 1180px it is an overlay, opened from the chevron
 * at the header's end.
 */

import { Fragment, type ReactNode, useEffect, useMemo, useState } from 'react'
import { FilesMediaGrid } from '../attachments/FilesMediaGrid.tsx'
import { isMessageDocumentPath, isVisualMediaName } from '../attachments/mediaTypes.ts'
import { type MediaRenameResult, MediaViewer } from '../attachments/MediaViewer.tsx'
import { useFileDrop } from '../import/import.tsx'
import { LinksInput } from '../links/links.tsx'
import { RailToggle } from '../shell/railToggle.tsx'
import { AttachFiles, type InitialAttachmentMetadata, useAttachFiles } from './attach.tsx'
import { type Backlink, fetchBacklinks } from './complete.ts'
import { homeOf, kindOf, railSectionOf, TYPE_MARKS } from './kinds.ts'
import {
  addAttachment,
  addKey,
  isEmptyRow,
  readAttachmentEntries,
  removeAttachment,
  type Row,
  updateAttachmentMetadata,
  writeValue,
} from './model.ts'
import { AddProperty, hrefOf, PropRow, YamlFace } from './rows.tsx'
import type { FrontmatterState } from './useFrontmatter.ts'

export interface OutlineItem {
  level: number
  text: string
  /** Scrolls the heading into view */
  go: () => void
  current: boolean
}

type Face = 'properties' | 'yaml'
const FACE_KEY = 'sky-frontmatter-face'
const BACKLINKS_SHOWN = 10
const MISSING_TAGS: Row = { key: 'tags', kind: 'tags', value: [], shape: 'missing' }

function rememberedFace(): Face {
  try {
    return sessionStorage.getItem(FACE_KEY) === 'yaml' ? 'yaml' : 'properties'
  } catch {
    return 'properties'
  }
}

function rememberFace(face: Face) {
  try {
    sessionStorage.setItem(FACE_KEY, face)
  } catch {
    // Then the face lasts for this page only.
  }
}

/** What points at the document, fetched when the path or the front matter changes. */
function useBacklinks(file: string, version: string): { items: Backlink[]; total: number } {
  const [found, setFound] = useState<{ items: Backlink[]; total: number }>({ items: [], total: 0 })
  useEffect(() => {
    // A document with no file yet — a blank note — has nothing pointing at it.
    if (!file) return
    let alive = true
    void fetchBacklinks(file).then((result) => {
      if (alive) setFound(result)
    })
    return () => {
      alive = false
    }
  }, [file, version])
  return found
}

function chipCount(rows: FrontmatterState['rows']): number {
  return rows.reduce((n, r) => n + (Array.isArray(r.value) ? r.value.length : 0), 0)
}

/** A file name written as words: `email_Jane-Doe_Pricing-thread` reads as "email · Jane Doe · Pricing thread". */
function readableLabel(label: string): string {
  if (!label.includes('_') && !label.includes('-')) return label
  return label
    .split('_')
    .map((part) => part.replace(/-/g, ' ').trim())
    .filter((part) => part.length > 0)
    .join(' · ')
}

function Section({
  title,
  count,
  children,
  extra,
  drop,
}: {
  title: string
  count?: number
  children: ReactNode
  extra?: ReactNode
  drop?: ReturnType<typeof useFileDrop>
}) {
  return (
    <section
      className="sky-rail-sec"
      data-section={title.toLowerCase().replace(/\s+/g, '-')}
      data-files-drop={drop ? '' : undefined}
      data-dragging={drop?.dragging ? '' : undefined}
      {...(drop ? drop.handlers : undefined)}
    >
      <h2 className="sky-rail-sec-h">
        <span>{title}</span>
        {count !== undefined ? <span className="sky-rail-count">{count}</span> : null}
        {extra}
      </h2>
      {children}
    </section>
  )
}

/** Copies the document's notebook-relative path with brief inline confirmation. */
function CopyPathButton({ path }: { path: string }) {
  const [copied, setCopied] = useState(false)
  useEffect(() => {
    setCopied(false)
  }, [path])
  useEffect(() => {
    if (!copied) return
    const timer = window.setTimeout(() => setCopied(false), 1800)
    return () => window.clearTimeout(timer)
  }, [copied])
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(path)
      setCopied(true)
    } catch {
      // Clipboard unavailable in this context.
    }
  }
  return (
    <button
      type="button"
      className="sky-rail-copy"
      aria-label="Copy file path"
      title={copied ? 'Copied' : 'Copy file path'}
      onClick={() => void copy()}
    >
      {copied ? 'Copied' : 'Copy'}
    </button>
  )
}

export function DocumentRail({
  state,
  file,
  day,
  documentTitle,
  inlineFiles,
  viewerFile,
  onViewerFileChange,
  renderViewer = true,
  hideVisualFiles = false,
  beforeRename,
  onRenamed,
  outline,
  onToggle,
  className,
  headerTitle,
  showCopyPath = false,
}: {
  state: FrontmatterState
  file: string
  /** The day a document under time/ belongs to, when it does */
  day?: string | null
  /** Document title shown in the MediaViewer browser tab title */
  documentTitle?: string
  /** Attachment filenames currently referenced inline in the document body */
  inlineFiles?: ReadonlySet<string>
  /** Optional controlled active viewer filename (when parent owns MediaViewer across rail collapse) */
  viewerFile?: string | null
  onViewerFileChange?: (file: string | null) => void
  /** Set false when the parent mounts MediaViewer outside the rail */
  renderViewer?: boolean
  /** Set true when the main page already showcases photos & videos (e.g. Moment page) to avoid duplicating them in the rail. */
  hideVisualFiles?: boolean
  /** Flush pending saves before renaming an attachment on disk */
  beforeRename?: () => Promise<void>
  /** Sync document/editor state after an attachment rename succeeds */
  onRenamed?: (result: MediaRenameResult) => void
  outline: OutlineItem[]
  /** Folds the rail away — the chevron in its corner. Absent where the rail sits inline, under a heading of its own. */
  onToggle?: () => void
  /** Optional extra class to scope surface-specific styling without affecting other rails. */
  className?: string
  /** Optional subtle title rendered beside the fold toggle in the rail header. */
  headerTitle?: string
  /** Show a one-click Copy button beside the Document path row. */
  showCopyPath?: boolean
}) {
  const dir = file.split('/')[0] ?? ''
  const [face, setFace] = useState<Face>(rememberedFace)
  const [allBacklinks, setAllBacklinks] = useState(false)
  const [internalViewerFile, setInternalViewerFile] = useState<string | null>(null)
  const activeViewerFile = onViewerFileChange ? (viewerFile ?? null) : internalViewerFile
  const setActiveViewerFile = onViewerFileChange ?? setInternalViewerFile
  useEffect(() => {
    if (!onViewerFileChange) setInternalViewerFile(null)
  }, [file, onViewerFileChange])

  const backlinks = useBacklinks(file, state.body)
  const shownFace: Face = state.error && face === 'properties' ? 'yaml' : face
  const choose = (next: Face) => {
    setFace(next)
    rememberFace(next)
  }
  const railRows = state.rows.filter(
    (row) => homeOf(row.kind) === 'rail' && (!state.readOnly || !isEmptyRow(row) || row.kind === 'auto'),
  )
  const rowsOf = (section: ReturnType<typeof railSectionOf>) =>
    railRows.filter((row) => railSectionOf(row.kind) === section)
  const links = rowsOf('links')
  const files = rowsOf('files')
  const otherFileRows = files.filter((r) => r.key !== 'attachments')
  const attachmentEntries = useMemo(() => readAttachmentEntries(state.body), [state.body])
  const railAttachmentEntries = useMemo(
    () => (hideVisualFiles ? attachmentEntries.filter((entry) => !isVisualMediaName(entry.file)) : attachmentEntries),
    [attachmentEntries, hideVisualFiles],
  )
  const visualEntries = useMemo(
    () => attachmentEntries.filter((entry) => isVisualMediaName(entry.file)),
    [attachmentEntries],
  )
  const document = rowsOf('document')
  const present = new Set<string>(state.rows.map((row) => row.key))
  const readOnly = state.readOnly
  const tags = !readOnly && !state.error && !present.has('tags') ? [MISSING_TAGS] : rowsOf('tags')
  // A file can be dropped or chosen in both reading and editing views on any saved non-message document
  // whose front matter parses cleanly — a blank note on the day waits until its first save.
  const isMessageDoc = isMessageDocumentPath(file)
  const canAttach = !state.error && file !== '' && !isMessageDoc
  const fileCount = railAttachmentEntries.length + chipCount(otherFileRows)
  const showFilesSection = hideVisualFiles
    ? railAttachmentEntries.length > 0 || otherFileRows.length > 0
    : files.length > 0 || attachmentEntries.length > 0 || canAttach || Boolean(day)
  const handleAddAttachment = async (name: string, initial?: InitialAttachmentMetadata) => {
    await state.amend((body) => {
      const added = addAttachment(body, name)
      const existingEntry = readAttachmentEntries(added).find((e) => e.file === name)
      const nextRel =
        initial?.rel && initial.rel.length > 0
          ? [...new Set([...(existingEntry?.rel ?? []), ...initial.rel])]
          : undefined
      const nextCaption =
        initial?.caption?.trim() && !existingEntry?.caption.trim() ? initial.caption.trim() : undefined
      if (!nextRel && !nextCaption) return added
      return updateAttachmentMetadata(added, name, {
        ...(nextRel ? { rel: nextRel } : {}),
        ...(nextCaption ? { caption: nextCaption } : {}),
      })
    })
  }
  const [removeError, setRemoveError] = useState('')
  const handleRemoveAttachment = async (name: string) => {
    setRemoveError('')
    try {
      await state.amend((body) => removeAttachment(body, name))
    } catch (err) {
      setRemoveError(err instanceof Error ? err.message : `Could not remove ${name} from Files.`)
    }
  }
  const attachController = useAttachFiles({
    file,
    onAdd: handleAddAttachment,
    onRemove: handleRemoveAttachment,
    beforeRename,
    onRenamed: (result) => {
      if (result.frontmatter !== undefined) state.adopt(result.frontmatter)
      onRenamed?.(result)
    },
    onAttached: (done) => {
      // Pop open the media viewer right after dropping a photo or video so face recognition,
      // naming, and captions can be reviewed immediately (like dropping a recording on a meeting).
      const firstVisual = done.find((a) => isVisualMediaName(a.name))
      if (firstVisual) setActiveViewerFile(firstVisual.name)
    },
  })
  const filesDrop = useFileDrop(canAttach, (dropped) => void attachController.take(dropped))
  const row = (r: (typeof state.rows)[number]) => (
    <Fragment key={r.key}>
      <PropRow
        row={r}
        file={file}
        readOnly={readOnly}
        resolved={state.resolved}
        focusKey={state.focusKey}
        body={state.body}
        commit={state.commit}
      />
    </Fragment>
  )
  const shownBacklinks = allBacklinks ? backlinks.items : backlinks.items.slice(0, BACKLINKS_SHOWN)

  return (
    <aside
      className={className ? `sky-rail ${className}` : 'sky-rail'}
      data-readonly={readOnly ? 'true' : undefined}
      aria-label="Details"
    >
      {onToggle ? (
        <div className="sky-rail-head">
          <RailToggle open onClick={onToggle} />
          {headerTitle ? <span className="sky-rail-title">{headerTitle}</span> : null}
        </div>
      ) : null}
      {tags.length > 0 ? <Section title="Tags">{tags.map(row)}</Section> : null}
      {links.length > 0 || !readOnly ? (
        <Section title="Links" count={chipCount(links)}>
          {links.length > 0 ? (
            links.map(row)
          ) : (
            <LinksInput
              values={[]}
              file={file}
              readOnly={readOnly}
              onChange={(values) => state.update((body) => writeValue(body, 'rel', 'rel', values))}
            />
          )}
        </Section>
      ) : null}
      {backlinks.total > 0 ? (
        <Section title="Linked From" count={backlinks.total}>
          <ul className="sky-backlinks">
            {shownBacklinks.map((item) => (
              <li key={item.path}>
                <a className="sky-backlink" href={hrefOf(item.path)}>
                  <span className="sky-prop-mark">{TYPE_MARKS[item.type] ?? ''}</span>
                  <span className="sky-backlink-label">{readableLabel(item.label)}</span>
                  <span className="sky-backlink-date">{item.date ? item.date.slice(5) : item.via}</span>
                </a>
              </li>
            ))}
          </ul>
          {backlinks.items.length > BACKLINKS_SHOWN && !allBacklinks ? (
            <button type="button" className="sky-rail-more" onClick={() => setAllBacklinks(true)}>
              {backlinks.total - BACKLINKS_SHOWN} more…
            </button>
          ) : null}
        </Section>
      ) : null}
      {showFilesSection ? (
        <Section
          title="Files"
          count={fileCount || undefined}
          drop={canAttach ? filesDrop : undefined}
          extra={filesDrop.dragging ? <span className="sky-rail-drop-hint">Drop to attach</span> : null}
        >
          {otherFileRows.map(row)}
          {railAttachmentEntries.length > 0 ? (
            <div className="sky-prop" data-key="attachments" data-kind="files">
              <span className="sky-prop-key">attachments</span>
              <div className="sky-prop-value">
                <FilesMediaGrid
                  docPath={file}
                  entries={railAttachmentEntries}
                  inlineFiles={inlineFiles}
                  isMessageDoc={isMessageDoc}
                  editable={canAttach}
                  resolved={state.resolved}
                  onOpenViewer={(name) => setActiveViewerFile(name)}
                  onRemoveAttachment={(name) => void handleRemoveAttachment(name)}
                />
                {removeError ? (
                  <p className="sky-fm-error" role="alert" style={{ marginTop: 6 }}>
                    {removeError}
                  </p>
                ) : null}
              </div>
            </div>
          ) : null}
          {railAttachmentEntries.length === 0 && otherFileRows.length === 0 && !canAttach ? (
            <p className="sky-rail-empty">No files yet.</p>
          ) : null}
          {canAttach && !hideVisualFiles ? (
            <AttachFiles
              file={file}
              day={day}
              listed={attachmentEntries.map((e) => e.file)}
              onAdd={handleAddAttachment}
              onRemove={handleRemoveAttachment}
              controller={attachController}
              dragging={Boolean(filesDrop.dragging)}
            />
          ) : null}
          {/* A note of a day: the day's files, all of them, as a page. */}
          {day ? (
            <a className="sky-rail-more sky-rail-all-files" href={`/${day}/files`}>
              All of the day’s files…
            </a>
          ) : null}
        </Section>
      ) : null}
      {outline.length > 1 ? (
        <Section title="Outline">
          <ul className="sky-outline">
            {outline.map((item, index) => (
              <li key={index} className={`l${item.level}${item.current ? ' on' : ''}`}>
                <button type="button" onClick={item.go}>
                  {item.text}
                </button>
              </li>
            ))}
          </ul>
        </Section>
      ) : null}
      <Section
        title="Document"
        extra={
          <span className="sky-props-faces" role="group" aria-label="Front matter face">
            <button
              type="button"
              data-face="properties"
              aria-pressed={shownFace === 'properties'}
              onClick={() => choose('properties')}
            >
              Rows
            </button>
            <button type="button" data-face="yaml" aria-pressed={shownFace === 'yaml'} onClick={() => choose('yaml')}>
              YAML
            </button>
          </span>
        }
      >
        {shownFace === 'yaml' ? (
          <YamlFace text={state.body} readOnly={readOnly} onCommit={state.commit} />
        ) : (
          <>
            {document.map(row)}
            <div className="sky-prop" data-key="path" data-kind="auto">
              <span className="sky-prop-key">path</span>
              <div className="sky-prop-value">
                {showCopyPath && file ? (
                  <div className="sky-rail-path-row">
                    <span className="sky-prop-text auto">{file}</span>
                    <CopyPathButton path={file} />
                  </div>
                ) : (
                  <span className="sky-prop-text auto">{file || 'Not saved yet'}</span>
                )}
              </div>
            </div>
            {!showFilesSection && day ? (
              <a className="sky-rail-more sky-rail-all-files" href={`/${day}/files`}>
                All of the day’s files…
              </a>
            ) : null}
            {!readOnly ? (
              <div className="sky-props-add">
                <AddProperty
                  dir={dir}
                  present={present}
                  onAdd={(key) => {
                    state.setFocusKey(key)
                    state.commit(addKey(state.body, key, kindOf(key, 'missing')))
                  }}
                />
              </div>
            ) : null}
          </>
        )}
      </Section>
      {renderViewer && file ? (
        <MediaViewer
          docPath={file}
          documentTitle={documentTitle || file.split('/').pop()?.replace(/\.md$/i, '') || 'Document'}
          items={visualEntries}
          activeFile={activeViewerFile}
          origin={isMessageDoc ? 'message' : 'attached'}
          resolved={state.resolved}
          onSelectFile={(next) => setActiveViewerFile(next)}
          onClose={() => setActiveViewerFile(null)}
          onUpdateMetadata={(target, patch) => state.amend((body) => updateAttachmentMetadata(body, target, patch))}
          beforeRename={beforeRename}
          onRenamed={(result) => {
            if (result.frontmatter !== undefined) state.adopt(result.frontmatter)
            onRenamed?.(result)
          }}
        />
      ) : null}
    </aside>
  )
}
