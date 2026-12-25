/**
 * A personal Moment page at `/<ymd>/moments/<slug>` (or `/<ymd>/moments/new`).
 * Gallery-first: photos and short videos can be dropped immediately (even before typing a title),
 * opening Sky's full MediaViewer with EXIF/GPS/captions/face recognition, alongside optional prose,
 * editable Who / Where metadata, and the shared Details rail.
 */

import './MomentMain.css'
import { ActionIcon, Button, Menu, SegmentedControl } from '@mantine/core'
import {
  type CSSProperties,
  type DragEvent,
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
import { PlainDate, ZonedDateTime } from '#universal/dates/nbdt/mod.ts'
import { isVisualMediaName } from '../attachments/mediaTypes.ts'
import { type MediaRenameResult, MediaViewer } from '../attachments/MediaViewer.tsx'
import { type EditorHandle, mountEditor } from '../editor/wysiwyg/mod.ts'
import { fileHref, resolveImageSrc, useDocScale } from '../explorer/explorer.tsx'
import { type Attached, attachedLine, attachFile, undoAttach } from '../frontmatter/attach.tsx'
import { IdentityLine } from '../frontmatter/Identity.tsx'
import { kindOf } from '../frontmatter/kinds.ts'
import {
  addAttachment,
  addKey,
  readAttachmentEntries,
  readFrontmatter,
  removeAttachment,
  updateAttachmentMetadata,
  writeValue,
} from '../frontmatter/model.ts'
import { useOutline } from '../frontmatter/outline.ts'
import { DocumentRail } from '../frontmatter/Rail.tsx'
import { useFrontmatter } from '../frontmatter/useFrontmatter.ts'
import type { FileRemoval } from '../lib/useFileRemoval.ts'
import { shortDate } from '../meetings/meetingPage.tsx'
import { FormatIcon } from '../notes/FormatIcon.tsx'
import { NoteSource } from '../notes/NoteSource.tsx'
import { useRail } from '../shell/rail.ts'
import { RailToggle } from '../shell/railToggle.tsx'
import {
  appendWho,
  applyMomentAttachmentPatch,
  composeMomentDocument,
  exifTimeFromFilename,
  fillWhereIfBlank,
  frontmatterOf,
  headingTitleOf,
  mergeMomentTags,
  momentTimeOf,
  momentTitleOf,
  momentWhenFromTimes,
  splitMomentDocument,
  syncMomentSummary,
  tagListOf,
  titleFromMediaFiles,
  untaggedPhotoPeople,
  whoListOf,
} from './document.ts'
import { MomentGallery } from './MomentGallery.tsx'
import { momentHref, NEW_MOMENT } from './routes.ts'
import { type MomentCategory, useMomentFile } from './useMomentFile.ts'

type View = 'rich' | 'markdown'

const CATEGORIES: MomentCategory[] = ['Personal', 'Professional']

function inPlace(go: () => void) {
  return (event: MouseEvent) => {
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
    event.preventDefault()
    go()
  }
}

export function MomentMain({
  ymd,
  slug,
  go,
  removal,
}: {
  ymd: string
  slug: string
  go: (to: string, replace?: boolean) => void
  removal?: FileRemoval
}) {
  const created = useRef<string | null>(null)
  const [opened, setOpened] = useState({ ymd, slug, open: slug, session: 0 })
  if (opened.ymd !== ymd || opened.slug !== slug) {
    if (opened.ymd === ymd && created.current === slug) {
      created.current = null
      setOpened({ ...opened, slug })
    } else setOpened({ ymd, slug, open: slug, session: opened.session + 1 })
  }
  const onCreated = useCallback(
    (name: string) => {
      created.current = name
      go(momentHref(ymd, name), true)
    },
    [go, ymd],
  )
  return (
    <Fragment key={opened.session}>
      <MomentPage ymd={opened.ymd} slug={opened.open} go={go} onCreated={onCreated} removal={removal} />
    </Fragment>
  )
}

function MomentPage({
  ymd,
  slug,
  go,
  onCreated,
  removal,
}: {
  ymd: string
  slug: string
  go: (to: string, replace?: boolean) => void
  onCreated: (slug: string) => void
  removal?: FileRemoval
}) {
  const editor = useRef<EditorHandle | null>(null)
  const editorRoot = useRef<HTMLDivElement>(null)
  const titleInputRef = useRef<HTMLTextAreaElement>(null)
  const scrollRef = useRef<HTMLDivElement>(null)
  const [view, setView] = useState<View>('rich')
  const viewRef = useRef<View>(view)
  viewRef.current = view
  const [source, setSource] = useState('')
  const [frontmatterText, setFrontmatterText] = useState<string | null>(null)
  const [titleText, setTitleText] = useState('')
  const [bodyText, setBodyText] = useState('')
  const frontmatterTextRef = useRef<string | null>(null)
  const titleRef = useRef('')
  const bodyRef = useRef('')
  const title = view === 'rich' ? titleText.trim() : momentTitleOf(source)
  const blank = bodyText.trim() === ''
  const [notice, setNotice] = useState<string | null>(null)
  const [startedAt] = useState(() => new ZonedDateTime().time)
  const [attachBusy, setAttachBusy] = useState<string | null>(null)
  const [attachedBatch, setAttachedBatch] = useState<Attached[] | null>(null)
  const [viewerFile, setViewerFile] = useState<string | null>(null)

  const frontmatterRef = useRef<ReturnType<typeof useFrontmatter> | null>(null)
  const file = useMomentFile(ymd, slug, {
    onCreated,
    onStamped: (content) => {
      setSource(content)
      if (viewRef.current === 'rich') {
        const stampedFm = frontmatterOf(content)
        const stampedHeading = headingTitleOf(content)
        if (!titleRef.current.trim() && stampedHeading) {
          titleRef.current = stampedHeading
          setTitleText(stampedHeading)
        }
        frontmatterTextRef.current = stampedFm
        setFrontmatterText(stampedFm)
        frontmatterRef.current?.adopt(stampedFm)
      }
    },
  })
  const fileRef = useRef(file)
  fileRef.current = file

  const commitParts = useCallback((patch: { frontmatter?: string | null; title?: string; body?: string }) => {
    const nextFm = patch.frontmatter !== undefined ? patch.frontmatter : frontmatterTextRef.current
    const nextTitle = patch.title !== undefined ? patch.title : titleRef.current
    const nextBody = patch.body !== undefined ? patch.body : bodyRef.current
    frontmatterTextRef.current = nextFm
    titleRef.current = nextTitle
    bodyRef.current = nextBody
    if (patch.frontmatter !== undefined) setFrontmatterText(nextFm)
    if (patch.title !== undefined) setTitleText(nextTitle)
    if (patch.body !== undefined) setBodyText(nextBody)
    const composed = composeMomentDocument({ frontmatter: nextFm, title: nextTitle, body: nextBody })
    fileRef.current.changed(composed)
    setSource(composed)
  }, [])

  const handleFrontmatterChange = useCallback(
    (nextFm: string | null) => {
      const prevSummary = summaryOfFrontmatter(frontmatterTextRef.current)
      const nextSummary = summaryOfFrontmatter(nextFm)
      const patch: { frontmatter: string | null; title?: string } = { frontmatter: nextFm }
      if (nextSummary && nextSummary !== prevSummary && nextSummary !== titleRef.current.trim()) {
        patch.title = nextSummary
      }
      commitParts(patch)
    },
    [commitParts],
  )

  const handleTitleChange = useCallback(
    (nextTitle: string) => {
      const clean = nextTitle.replace(/\r?\n/g, ' ')
      titleRef.current = clean
      setTitleText(clean)
      const syncedFm = syncMomentSummary(frontmatterTextRef.current, clean)
      if (syncedFm !== null && syncedFm !== frontmatterTextRef.current) {
        frontmatterRef.current?.commit(syncedFm)
      } else {
        commitParts({ title: clean })
      }
    },
    [commitParts],
  )

  const handleBodyChange = useCallback(
    (nextBody: string) => {
      commitParts({ body: nextBody })
    },
    [commitParts],
  )

  const handleMarkdownChange = useCallback((content: string) => {
    fileRef.current.changed(content)
    setSource(content)
  }, [])

  const shown = file.shown
  const [syncedGen, setSyncedGen] = useState(0)
  if (shown && shown.generation !== syncedGen) {
    const parts = splitMomentDocument(shown.text)
    setSyncedGen(shown.generation)
    setSource(shown.text)
    setFrontmatterText(parts.frontmatter)
    setTitleText(parts.title)
    setBodyText(parts.body)
  }

  useEffect(() => {
    if (!shown) return
    const parts = splitMomentDocument(shown.text)
    frontmatterTextRef.current = parts.frontmatter
    titleRef.current = parts.title
    bodyRef.current = parts.body
  }, [shown])

  useEffect(() => {
    setViewerFile(null)
  }, [file.path])

  useEffect(() => {
    if (!attachedBatch) return
    const timer = window.setTimeout(() => setAttachedBatch(null), 8000)
    return () => window.clearTimeout(timer)
  }, [attachedBatch])

  const switchView = (next: string) => {
    if (next !== 'rich' && next !== 'markdown') return
    if (next === view) return
    if (next === 'markdown') {
      const currentBody = editor.current?.content() ?? bodyRef.current
      if (currentBody !== bodyRef.current) commitParts({ body: currentBody })
    } else {
      const parts = splitMomentDocument(file.current())
      frontmatterTextRef.current = parts.frontmatter
      titleRef.current = parts.title
      bodyRef.current = parts.body
      setFrontmatterText(parts.frontmatter)
      setTitleText(parts.title)
      setBodyText(parts.body)
    }
    setView(next)
  }

  const frontmatter = useFrontmatter(
    view === 'rich' ? frontmatterText : frontmatterOf(source),
    file.path ?? '',
    view === 'rich' && shown ? handleFrontmatterChange : undefined,
  )
  frontmatterRef.current = frontmatter
  const identityFrontmatter = useMemo(
    () => ({
      ...frontmatter,
      rows: frontmatter.rows.filter((row) => row.key !== 'type' && row.key !== 'summary'),
    }),
    [frontmatter],
  )

  const visualEntries = useMemo(
    () => readAttachmentEntries(frontmatter.body).filter((entry) => isVisualMediaName(entry.file)),
    [frontmatter.body],
  )
  const currentWho = useMemo(() => whoListOf(frontmatter.body), [frontmatter.body])
  const currentTags = useMemo(() => tagListOf(frontmatter.body), [frontmatter.body])
  const prevTagsRef = useRef<string[]>([])
  const suppressedTagsRef = useRef<Set<string>>(new Set())
  const enrichingTagsRef = useRef(false)
  const tagEnrichAbortRef = useRef<AbortController | null>(null)
  const tagEnrichTimerRef = useRef<number | undefined>(undefined)
  const mountedRef = useRef(true)
  const attachingRef = useRef(false)
  const renamingRef = useRef(false)
  const pendingTagEnrichRef = useRef(false)
  const reloadPromiseRef = useRef<Promise<void> | null>(null)

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      window.clearTimeout(tagEnrichTimerRef.current)
      tagEnrichAbortRef.current?.abort()
    }
  }, [])

  // Remember tags the user explicitly removes so background enrichment never re-adds them.
  useEffect(() => {
    const prev = prevTagsRef.current
    const currentSet = new Set(currentTags.map((t) => t.toLowerCase()))
    for (const oldTag of prev) {
      if (!currentSet.has(oldTag.toLowerCase())) suppressedTagsRef.current.add(oldTag.toLowerCase())
    }
    for (const tag of currentTags) suppressedTagsRef.current.delete(tag.toLowerCase())
    prevTagsRef.current = currentTags
  }, [currentTags])

  const requestTagEnrichment = useCallback(
    async (explicitSlug?: string) => {
      const targetSlug = explicitSlug ?? fileRef.current.slug
      if (!targetSlug || targetSlug === NEW_MOMENT || enrichingTagsRef.current) return
      enrichingTagsRef.current = true
      const abort = new AbortController()
      tagEnrichAbortRef.current = abort
      try {
        await fileRef.current.flush()
        if (!mountedRef.current || abort.signal.aborted) return
        const res = await fetch(
          `/day/${encodeURIComponent(ymd)}/moments/${encodeURIComponent(targetSlug)}/enrich-tags`,
          {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: '{}',
            signal: abort.signal,
          },
        )
        if (!res.ok || !mountedRef.current || abort.signal.aborted) return
        const data = (await res.json().catch(() => null)) as { tags?: unknown } | null
        const suggested = Array.isArray(data?.tags)
          ? data.tags.filter((tag): tag is string => typeof tag === 'string' && tag.trim().length > 0)
          : []
        if (suggested.length === 0 || !mountedRef.current || viewRef.current !== 'rich') return
        await frontmatterRef.current?.amend((body) => mergeMomentTags(body, suggested, suppressedTagsRef.current))
        if (mountedRef.current) await fileRef.current.flush()
      } catch {
        // Tag enrichment is optional and must never disrupt editing.
      } finally {
        if (tagEnrichAbortRef.current === abort) tagEnrichAbortRef.current = null
        enrichingTagsRef.current = false
      }
    },
    [ymd],
  )

  const suggestedWho = useMemo(() => untaggedPhotoPeople(visualEntries, currentWho), [visualEntries, currentWho])
  const hasWhoRow = useMemo(() => frontmatter.rows.some((r) => r.key === 'who'), [frontmatter.rows])
  const hasWhereRow = useMemo(() => frontmatter.rows.some((r) => r.key === 'where'), [frontmatter.rows])

  const { open: railOpen, toggle: toggleRail } = useRail(`moments/${ymd}`)
  const [scale] = useDocScale()
  const outline = useOutline(scrollRef, [shown?.generation, view])

  const missing = file.kind === 'missing'
  const loadFailed = file.kind === 'error' && !shown
  const ready = shown !== null && !missing
  const dayHref = `/${ymd}`
  const dayLabel = `${new PlainDate(ymd).dayLong}, ${shortDate(ymd)}`
  const momentTitle = title || (file.kind === 'loading' ? 'Moment' : file.path ? 'Untitled moment' : 'New moment')

  useEffect(() => {
    if (!viewerFile) {
      document.title = missing
        ? 'sky · Moment not found'
        : loadFailed
          ? 'sky · Moment unavailable'
          : `sky · ${momentTitle}`
    }
  }, [missing, loadFailed, momentTitle, viewerFile])

  const addMediaFiles = async (files: File[]) => {
    if (files.length === 0 || attachingRef.current || attachBusy) return
    attachingRef.current = true
    setNotice(null)
    setAttachedBatch(null)
    const fallbackTitle = title || titleFromMediaFiles(files)
    const done: Attached[] = []
    const droppedExifTimes: string[] = []
    const hadNoVisuals = visualEntries.length === 0
    try {
      const docPath = await fileRef.current.ensureCreated(fallbackTitle)
      if (!docPath) {
        setNotice('Could not create the moment file yet. Try again.')
        return
      }
      for (const f of files) {
        const visual = isVisualMediaName(f.name)
        setAttachBusy(visual ? `Adding ${f.name}…` : `Attaching ${f.name}…`)
        const result = await attachFile(f, docPath, (fraction) =>
          setAttachBusy(`Copying ${f.name} · ${Math.round(fraction * 100)}%`),
        )
        const exifTime = visual ? exifTimeFromFilename(result.name) : null
        if (exifTime) droppedExifTimes.push(exifTime)
        const nextWhen = hadNoVisuals ? momentWhenFromTimes(ymd, droppedExifTimes) : null
        await frontmatterRef.current?.amend((body) => {
          let next = addAttachment(body, result.name)
          if (result.locationRef || result.suggestedCaption) {
            const existing = readAttachmentEntries(next).find((e) => e.file === result.name)
            const nextRel = result.locationRef
              ? [...new Set([...(existing?.rel ?? []), result.locationRef])]
              : undefined
            const nextCaption =
              result.suggestedCaption?.trim() && !existing?.caption.trim() ? result.suggestedCaption.trim() : undefined
            if (nextRel || nextCaption) {
              next = updateAttachmentMetadata(next, result.name, {
                ...(nextRel ? { rel: nextRel } : {}),
                ...(nextCaption ? { caption: nextCaption } : {}),
              })
            }
          }
          if (result.locationRef) next = fillWhereIfBlank(next, result.locationRef)
          if (nextWhen) next = writeValue(next, 'when', 'date', nextWhen)
          return next
        })
        done.push(result)
      }
      await fileRef.current.flush()
      if (hadNoVisuals && done.length > 0) void requestTagEnrichment()
    } catch (err) {
      if (done.length > 0) await fileRef.current.flush().catch(() => {})
      setNotice(err instanceof Error ? err.message : 'Could not attach one or more files.')
    } finally {
      attachingRef.current = false
      setAttachBusy(null)
    }
    if (done.length > 0) {
      setAttachedBatch(done)
      const fallbackError = done.find((a) => a.namingStatus === 'fallback' && a.namingError)?.namingError
      if (fallbackError) setNotice(`Auto-naming unavailable: ${fallbackError}`)
    }
  }

  const handleUndoAttach = async () => {
    const items = attachedBatch ?? []
    setAttachedBatch(null)
    try {
      await undoAttach(items)
      for (const item of items) {
        if (!item.moveId) continue
        await frontmatterRef.current?.amend((body) => removeAttachment(body, item.name))
      }
      await fileRef.current.flush()
    } catch (err) {
      setNotice(err instanceof Error ? err.message : 'Could not undo file move.')
    }
  }

  const handleRemoveVisual = async (targetFile: string) => {
    await frontmatter.amend((body) => removeAttachment(body, targetFile))
    await fileRef.current.flush()
  }

  const handlePromoteWho = async (person: string) => {
    await frontmatter.amend((body) => appendWho(body, person))
    await fileRef.current.flush()
  }

  const addFactRow = async (key: 'who' | 'where') => {
    const ensured = file.path ? file.path : await fileRef.current.ensureCreated(title || 'Moment')
    if (!ensured) return
    frontmatterRef.current?.update((body) => addKey(body, key, kindOf(key, 'missing')))
    frontmatterRef.current?.setFocusKey(key)
  }

  const copyPath = async () => {
    if (!file.path) return
    try {
      await navigator.clipboard.writeText(file.path)
      setNotice('Path copied')
    } catch {
      setNotice(file.path)
    }
  }

  const deleteMoment = () => {
    if (!file.path || !removal) return
    void removal.remove(file.path, {
      after: dayHref,
      restore: momentHref(ymd, file.slug),
      before: async () => {
        const ok = await fileRef.current.flush()
        if (!ok) throw new Error('Could not save pending edits before deleting this moment.')
        fileRef.current.markDeleted()
      },
    })
  }

  const dropOnPage = (event: DragEvent) => {
    if (view !== 'rich' || !event.dataTransfer.types.includes('Files')) return
    event.preventDefault()
    if (event.type === 'drop') void addMediaFiles(Array.from(event.dataTransfer.files))
  }

  const scheduleTagEnrichment = useCallback(() => {
    window.clearTimeout(tagEnrichTimerRef.current)
    tagEnrichTimerRef.current = undefined
    if (renamingRef.current) {
      pendingTagEnrichRef.current = true
      return
    }
    tagEnrichTimerRef.current = window.setTimeout(() => {
      tagEnrichTimerRef.current = undefined
      if (renamingRef.current) {
        pendingTagEnrichRef.current = true
        return
      }
      void requestTagEnrichment()
    }, 150)
  }, [requestTagEnrichment])

  const beforeRename = useCallback(async () => {
    renamingRef.current = true
    if (tagEnrichTimerRef.current !== undefined) {
      window.clearTimeout(tagEnrichTimerRef.current)
      tagEnrichTimerRef.current = undefined
      pendingTagEnrichRef.current = true
    }
    await fileRef.current.flush()
  }, [])

  const handleRenamed = useCallback((result: MediaRenameResult) => {
    if (result.frontmatter !== undefined) {
      frontmatterTextRef.current = result.frontmatter
      setFrontmatterText(result.frontmatter)
    }
    setViewerFile((cur) => (cur === result.oldFile ? result.newFile : cur))
    reloadPromiseRef.current = fileRef.current.reload()
  }, [])

  const afterRename = useCallback(() => {
    renamingRef.current = false
    const pendingReload = reloadPromiseRef.current
    reloadPromiseRef.current = null
    if (!pendingTagEnrichRef.current) return
    pendingTagEnrichRef.current = false
    void (async () => {
      if (pendingReload) await pendingReload
      await requestTagEnrichment()
    })()
  }, [requestTagEnrichment])

  return (
    <div className="sky-main sky-main-rail sky-moment-page" data-rail={railOpen ? 'open' : 'closed'}>
      <div className="sky-doc-column">
        <header className="sky-head">
          <span className="sky-title sky-crumbs">
            <span className="sky-crumb-dirs">
              <a className="sky-crumb" href={dayHref} onClick={inPlace(() => go(dayHref))}>
                {dayLabel}
              </a>
              <span className="sky-crumb-sep">›</span>
            </span>
            <span className="sky-crumb-name">Moment</span>
          </span>
          {ready && (
            <nav className="sky-tabs">
              {file.statusText && (
                <span className="sky-head-count" data-state={file.kind} role="status">
                  {file.statusText}
                </span>
              )}
              {file.kind === 'conflict' && (
                <>
                  <Button size="sm" variant="primary" onClick={() => void file.keepMine()}>
                    Keep mine
                  </Button>
                  <Button size="sm" onClick={file.takeSaved}>
                    Use the saved one
                  </Button>
                </>
              )}
              <SegmentedControl
                className="sky-note-view"
                aria-label="View"
                size="xs"
                radius="md"
                value={view}
                onChange={switchView}
                data={[
                  { value: 'rich', label: 'Rich Text' },
                  { value: 'markdown', label: 'Markdown' },
                ]}
              />
              {!railOpen && <RailToggle open={false} onClick={toggleRail} />}
              <Menu position="bottom-end" shadow="md" width={220}>
                <Menu.Target>
                  <ActionIcon size="lg" aria-label="More">
                    ⋯
                  </ActionIcon>
                </Menu.Target>
                <Menu.Dropdown>
                  <Menu.Item disabled={!file.path} onClick={() => file.path && go(fileHref(file.path))}>
                    Open in Explorer
                  </Menu.Item>
                  <Menu.Item disabled={!file.path} onClick={() => void copyPath()}>
                    Copy path
                  </Menu.Item>
                  {removal && (
                    <Menu.Item color="red" disabled={!file.path || removal.removing} onClick={deleteMoment}>
                      Delete
                    </Menu.Item>
                  )}
                </Menu.Dropdown>
              </Menu>
            </nav>
          )}
        </header>

        {(file.problem || notice) && ready && (
          <p className="sky-moment-notice" role={file.problem ? 'alert' : 'status'}>
            {file.problem ?? notice}
          </p>
        )}

        <div className="sky-scroll" ref={scrollRef} onDragOver={dropOnPage} onDrop={dropOnPage}>
          {missing ? (
            <div className="sky-blank">
              <p>
                There is no moment called <code>{slug}</code> on {dayLabel}.
              </p>
              <p>
                <a href={dayHref} onClick={inPlace(() => go(dayHref))}>
                  Back to the day
                </a>{' '}
                or{' '}
                <a href={momentHref(ymd, NEW_MOMENT)} onClick={inPlace(() => go(momentHref(ymd, NEW_MOMENT)))}>
                  add a new moment
                </a>
                .
              </p>
            </div>
          ) : loadFailed ? (
            <div className="sky-blank">
              <p role="alert">{file.problem ?? 'Could not load this moment.'}</p>
              <p>
                <Button size="sm" variant="secondary" onClick={() => void file.reload()}>
                  Retry
                </Button>{' '}
                <a href={dayHref} onClick={inPlace(() => go(dayHref))}>
                  Back to the day
                </a>
              </p>
            </div>
          ) : ready ? (
            <article className="sky-doc sky-moment" style={{ '--sky-doc-scale': scale } as CSSProperties}>
              <MomentMeta
                time={momentTimeOf(view === 'rich' ? frontmatterText : frontmatterOf(source)) ?? startedAt}
                category={file.category}
                onCategory={file.setCategory}
              />

              {view === 'rich' ? (
                <>
                  <MomentTitle
                    value={titleText}
                    inputRef={titleInputRef}
                    autoFocus={slug === NEW_MOMENT && shown.generation === 1}
                    onChange={handleTitleChange}
                    onEnter={() => editor.current?.focusStart()}
                  />

                  <div className="sky-moment-facts">
                    <IdentityLine
                      state={identityFrontmatter}
                      file={file.path ?? ''}
                      onLeave={() => editor.current?.focusStart()}
                    />
                    {(!hasWhoRow || !hasWhereRow) && (
                      <div className="sky-moment-facts-add">
                        {!hasWhoRow && (
                          <button type="button" className="sky-moment-fact-btn" onClick={() => void addFactRow('who')}>
                            + Add people
                          </button>
                        )}
                        {!hasWhereRow && (
                          <button
                            type="button"
                            className="sky-moment-fact-btn"
                            onClick={() => void addFactRow('where')}
                          >
                            + Add place
                          </button>
                        )}
                      </div>
                    )}
                    {suggestedWho.length > 0 ? (
                      <div className="sky-moment-who-suggest">
                        <span>Also in these photos:</span>
                        {suggestedWho.map((person) => (
                          <button
                            key={person}
                            type="button"
                            className="sky-moment-who-chip"
                            onClick={() => void handlePromoteWho(person)}
                          >
                            + Add {person} to Who
                          </button>
                        ))}
                      </div>
                    ) : null}
                  </div>

                  <div className="sky-moment-story-wrap">
                    <MomentEditor
                      text={splitMomentDocument(file.current()).body}
                      generation={shown.generation}
                      handle={editor}
                      root={editorRoot}
                      path={file.path}
                      blank={blank}
                      onChange={handleBodyChange}
                      onReachTop={() => titleInputRef.current?.focus()}
                      onFiles={(files) => void addMediaFiles(files)}
                      onError={setNotice}
                    />
                  </div>

                  <MomentGallery
                    docPath={file.path}
                    items={visualEntries}
                    resolved={frontmatter.resolved}
                    busy={attachBusy}
                    statusLine={attachedBatch ? attachedLine(attachedBatch) : null}
                    canUndoAttach={Boolean(attachedBatch?.some((item) => item.moveId))}
                    onAddFiles={(files) => void addMediaFiles(files)}
                    onOpenFile={(target) => setViewerFile(target)}
                    onRemoveFile={(target) => void handleRemoveVisual(target)}
                    onUndoAttach={() => void handleUndoAttach()}
                    onNavigate={go}
                  />
                </>
              ) : (
                <NoteSource text={source} path={file.path} onChange={handleMarkdownChange} />
              )}
            </article>
          ) : null}
        </div>
      </div>

      {ready && railOpen ? (
        <DocumentRail
          state={frontmatter}
          file={file.path ?? ''}
          day={ymd}
          documentTitle={momentTitle}
          viewerFile={viewerFile}
          onViewerFileChange={setViewerFile}
          renderViewer={false}
          hideVisualFiles
          beforeRename={beforeRename}
          onRenamed={handleRenamed}
          outline={outline}
          onToggle={toggleRail}
        />
      ) : null}

      {ready && file.path ? (
        <MediaViewer
          docPath={file.path}
          documentTitle={momentTitle}
          items={visualEntries}
          activeFile={viewerFile}
          resolved={frontmatter.resolved}
          onSelectFile={(next) => setViewerFile(next)}
          onClose={() => setViewerFile(null)}
          onNavigate={go}
          onUpdateMetadata={async (target, patch) => {
            const beforeWhoCount = whoListOf(frontmatterRef.current?.body ?? null).length
            await frontmatter.amend((body) => applyMomentAttachmentPatch(body, target, patch))
            await fileRef.current.flush()
            const afterWhoCount = whoListOf(frontmatterRef.current?.body ?? null).length
            if (afterWhoCount > beforeWhoCount) scheduleTagEnrichment()
          }}
          beforeRename={beforeRename}
          onRenamed={handleRenamed}
          afterRename={afterRename}
        />
      ) : null}
    </div>
  )
}

function MomentMeta({
  time,
  category,
  onCategory,
}: {
  time: string
  category: MomentCategory
  onCategory: (category: MomentCategory) => void
}) {
  return (
    <div className="sky-moment-meta">
      <span className="sky-moment-time">
        <FormatIcon name="clock" size={16} />
        {time}
      </span>
      <Menu position="bottom-start" shadow="md" width={190}>
        <Menu.Target>
          <button type="button" className="sky-moment-category" aria-label={`Category: ${category}`}>
            {category}
            <FormatIcon name="chevron" size={13} />
          </button>
        </Menu.Target>
        <Menu.Dropdown>
          {CATEGORIES.map((option) => (
            <Menu.Item
              key={option}
              onClick={() => onCategory(option)}
              rightSection={option === category ? <span aria-hidden="true">✓</span> : null}
            >
              {option}
            </Menu.Item>
          ))}
        </Menu.Dropdown>
      </Menu>
    </div>
  )
}

function summaryOfFrontmatter(frontmatter: string | null): string {
  if (!frontmatter) return ''
  const row = readFrontmatter(frontmatter).rows.find((item) => item.key === 'summary')
  return typeof row?.value === 'string' ? row.value.trim() : ''
}

function MomentTitle({
  value,
  inputRef,
  autoFocus,
  onChange,
  onEnter,
}: {
  value: string
  inputRef: RefObject<HTMLTextAreaElement | null>
  autoFocus: boolean
  onChange: (title: string) => void
  onEnter: () => void
}) {
  useLayoutEffect(() => {
    const el = inputRef.current
    if (!el) return
    el.style.height = '0px'
    el.style.height = `${el.scrollHeight}px`
  }, [value, inputRef])

  useEffect(() => {
    const el = inputRef.current
    if (!el) return
    let lastWidth = el.clientWidth
    const observer = new ResizeObserver(() => {
      if (el.clientWidth === lastWidth) return
      lastWidth = el.clientWidth
      el.style.height = '0px'
      el.style.height = `${el.scrollHeight}px`
    })
    observer.observe(el)
    return () => observer.disconnect()
  }, [inputRef])

  useEffect(() => {
    if (autoFocus) inputRef.current?.focus()
  }, [autoFocus, inputRef])

  return (
    <textarea
      ref={inputRef}
      className="sky-moment-title"
      rows={1}
      value={value}
      placeholder="Name this moment…"
      aria-label="Moment title"
      spellCheck
      onChange={(event) => onChange(event.target.value)}
      onKeyDown={(event) => {
        if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
          event.preventDefault()
          onEnter()
        }
      }}
    />
  )
}

function MomentEditor({
  text,
  generation,
  handle,
  root,
  path,
  blank,
  onChange,
  onReachTop,
  onFiles,
  onError,
}: {
  text: string
  generation: number
  handle: RefObject<EditorHandle | null>
  root: RefObject<HTMLDivElement | null>
  path: string | null
  blank: boolean
  onChange: (content: string) => void
  onReachTop: () => void
  onFiles: (files: File[]) => void
  onError: (text: string) => void
}) {
  const hooks = useRef({ onChange, onReachTop, onFiles, onError, path })
  hooks.current = { onChange, onReachTop, onFiles, onError, path }
  useEffect(() => {
    const element = root.current
    if (!element) return
    const mounted = mountEditor(
      element,
      {
        apiPath: '',
        content: text,
        version: 0,
        local: true,
        resolveImage: (src) => (hooks.current.path ? resolveImageSrc(hooks.current.path, src) : src),
      },
      {
        onStatus: (kind, words) => {
          if (kind === 'error') hooks.current.onError(words)
        },
        onConflict: () => {},
        onChange: (content) => hooks.current.onChange(content),
        onReachTop: () => hooks.current.onReachTop(),
        onFiles: (files) => hooks.current.onFiles(files),
      },
    )
    handle.current = mounted
    return () => {
      handle.current = null
      mounted.destroy()
    }
  }, [generation, handle, root]) // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <div
      className="sky-doc-body sky-wysiwyg sky-moment-editor"
      ref={root}
      role="textbox"
      aria-label="Moment note"
      aria-multiline="true"
      aria-placeholder="Add a short note or story if you like — totally optional."
      data-blank={blank || undefined}
    />
  )
}
