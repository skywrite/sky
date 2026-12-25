/**
 * A file added to a document from the rail: dropped on the Files section, or picked in a dialog
 * that shows what is beside the document already and can bring a file in from this Mac. For a
 * file brought in, the service looks for the original first and, finding it, moves it in beside
 * the document — nothing uploads; not found, the bytes go up and a copy lands. Either way the
 * name joins the document's `attachments:` list, the way every capture records its files.
 */

import { Button, Checkbox, Drawer, FileButton, Modal } from '@mantine/core'
import { useMediaQuery } from '@mantine/hooks'
import { type DragEvent, useEffect, useRef, useState } from 'react'
import { type DayFile, readListing } from '../attachments/files.tsx'
import { type ListedFile, type Locate, type Located, post, sizeLabel, uploadBytes } from '../attachments/keep.ts'
import { attachmentRenameHref, isVisualMediaName } from '../attachments/mediaTypes.ts'
import type { MediaRenameResult } from '../attachments/MediaViewer.tsx'

export interface InitialAttachmentMetadata {
  rel?: readonly string[]
  caption?: string
}

/** What adding did — the note's words, and what Undo reverses. */
export interface Attached {
  name: string
  moved: boolean
  moveId: string | null
  from: Located | null
  /** The file was beside the document already; only the list changed */
  already: boolean
  namingStatus?: 'preserved' | 'described' | 'fallback'
  namingError?: string
  /** Optional plain-text caption generated on drop for visual media. */
  suggestedCaption?: string
  /** City-level Sky Place reference resolved from capture GPS on drop (e.g. `places/FR/Paris`). */
  locationRef?: string
  locationLabel?: string
}

function api(route: 'attach' | 'attach-locate' | 'attach-move', file: string): string {
  return `/docs/_api/${route}/${file.split('/').map(encodeURIComponent).join('/')}`
}

/** Day documents share the Files page's listing, including references from every note in the day. */
export async function listBeside(doc: string, day?: string | null): Promise<DayFile[]> {
  if (day) return (await readListing(day)).files
  const r = await fetch(api('attach', doc))
  const body = (await r.json().catch(() => ({}))) as { files?: ListedFile[]; message?: string }
  if (!r.ok) throw new Error(body.message ?? `${r.status}`)
  return body.files ?? []
}

const NOT_FOUND: Locate = { token: '', match: null, ambiguous: [], already: false }

/**
 * The original moves in when the look finds it (the likelier folder when two hold it); otherwise
 * the bytes land as a copy. A file already beside the document stays as it is.
 */
export async function attachFile(file: File, doc: string, onProgress: (fraction: number) => void): Promise<Attached> {
  const locate = await post<Locate>(api('attach-locate', doc), {
    name: file.name,
    size: file.size,
    lastModified: file.lastModified,
  }).catch(() => NOT_FOUND)
  if (locate.already) return listedOnly(locate.alreadyFile ?? file.name)
  const original = locate.match?.path ?? locate.ambiguous[0]?.path ?? null
  if (original) {
    const moved = await post<{
      file: string
      moveId: string
      from: Located
      namingStatus?: 'preserved' | 'described' | 'fallback'
      namingError?: string
      suggestedCaption?: string
      locationRef?: string
      locationLabel?: string
    }>(api('attach-move', doc), {
      token: locate.token,
      path: original,
      name: file.name,
    })
    return {
      name: moved.file,
      moved: true,
      moveId: moved.moveId,
      from: moved.from,
      already: false,
      ...(moved.namingStatus ? { namingStatus: moved.namingStatus } : {}),
      ...(moved.namingError ? { namingError: moved.namingError } : {}),
      ...(moved.suggestedCaption ? { suggestedCaption: moved.suggestedCaption } : {}),
      ...(moved.locationRef ? { locationRef: moved.locationRef } : {}),
      ...(moved.locationLabel ? { locationLabel: moved.locationLabel } : {}),
    }
  }
  const url = `${api('attach', doc)}?name=${encodeURIComponent(file.name)}`
  const copied = await uploadBytes<{
    file: string
    namingStatus?: 'preserved' | 'described' | 'fallback'
    namingError?: string
    suggestedCaption?: string
    locationRef?: string
    locationLabel?: string
  }>(url, file, onProgress)
  return {
    name: copied.file,
    moved: false,
    moveId: null,
    from: null,
    already: false,
    ...(copied.namingStatus ? { namingStatus: copied.namingStatus } : {}),
    ...(copied.namingError ? { namingError: copied.namingError } : {}),
    ...(copied.suggestedCaption ? { suggestedCaption: copied.suggestedCaption } : {}),
    ...(copied.locationRef ? { locationRef: copied.locationRef } : {}),
    ...(copied.locationLabel ? { locationLabel: copied.locationLabel } : {}),
  }
}

/** A file that was beside the document all along: nothing moved, the list gained its name. */
function listedOnly(name: string): Attached {
  return { name, moved: false, moveId: null, from: null, already: true }
}

/** Every move in the batch goes back where it came from. */
export async function undoAttach(attached: Attached[]): Promise<void> {
  for (const a of attached) if (a.moveId) await post('/docs/_api/attach-undo', { moveId: a.moveId })
}

/** The note's sentence for one file or a batch. */
export function attachedLine(attached: Attached[]): string {
  const first = attached[0]
  if (!first) return ''
  if (attached.length === 1) {
    if (first.already) return `Listed “${first.name}”`
    if (first.moved) return `Moved “${first.name}” here${first.from ? ` from ${first.from.where}` : ''}`
    return `Kept a copy of “${first.name}” here`
  }
  const moved = attached.filter((a) => a.moved).length
  const copied = attached.filter((a) => !a.moved && !a.already).length
  const listed = attached.filter((a) => a.already).length
  const files = (n: number) => `${n} file${n === 1 ? '' : 's'}`
  const parts: string[] = []
  if (moved > 0) parts.push(`moved ${files(moved)} here`)
  if (copied > 0) parts.push(`kept ${copied} cop${copied === 1 ? 'y' : 'ies'}`)
  if (listed > 0) parts.push(`listed ${files(listed)}`)
  const line = parts.join(', ')
  return line.charAt(0).toUpperCase() + line.slice(1)
}

/** The extension as a chip, or the kind when the extension says less. */
function extChip(file: ListedFile): string {
  const dot = file.name.lastIndexOf('.')
  const ext = dot > 0 ? file.name.slice(dot + 1).toUpperCase() : ''
  return ext.length > 0 && ext.length <= 5 ? ext : file.kind.toUpperCase()
}

/**
 * The dialog behind "choose files…": files no note in the day attaches come first,
 * then files attached anywhere in the day. Only this document's files are disabled.
 */
function AttachDialog({
  file,
  day,
  listed,
  opened,
  onClose,
  onPick,
  onBring,
}: {
  file: string
  day?: string | null
  /** The names the document lists already */
  listed: string[]
  opened: boolean
  onClose: () => void
  /** Names ticked in the dialog */
  onPick: (names: string[]) => void
  /** Files chosen from this Mac */
  onBring: (files: File[]) => void
}) {
  const phone = useMediaQuery('(max-width: 900px)') ?? false
  const [beside, setBeside] = useState<DayFile[] | null>(null)
  const [problem, setProblem] = useState<string | null>(null)
  const [picked, setPicked] = useState<Set<string>>(new Set())
  useEffect(() => {
    if (!opened) return
    let alive = true
    setBeside(null)
    setPicked(new Set())
    setProblem(null)
    listBeside(file, day)
      .then((files) => alive && setBeside(files))
      .catch((err: Error) => {
        if (!alive) return
        setProblem(err.message)
        setBeside([])
      })
    return () => {
      alive = false
    }
  }, [opened, file, day])
  const toggle = (name: string) =>
    setPicked((previous) => {
      const next = new Set(previous)
      if (next.has(name)) next.delete(name)
      else next.add(name)
      return next
    })
  const attachedNames = new Set([...listed, ...(beside ?? []).filter((f) => f.listedBy).map((f) => f.name)])
  const groups = [
    { title: 'Not Attached', attached: false, files: beside?.filter((f) => !attachedNames.has(f.name)) ?? [] },
    { title: 'Attached', attached: true, files: beside?.filter((f) => attachedNames.has(f.name)) ?? [] },
  ]
  const body = (
    <div className={`sky-confirm sky-attach-dialog${phone ? ' sky-sheet' : ''}`}>
      {phone ? <div className="sky-sheet-handle" /> : null}
      <div className="sky-confirm-title">Add files</div>
      {beside === null ? (
        <p className="sky-attach-empty">Looking…</p>
      ) : beside.length === 0 ? (
        <p className="sky-attach-empty">Nothing beside the document yet.</p>
      ) : (
        <div className="sky-attach-list">
          {groups.map(({ title, attached, files }) =>
            attached && files.length === 0 ? null : (
              <section key={title} className="sky-attach-group" aria-label={title}>
                <h3 className="sky-attach-group-title">
                  {title}
                  <span className="sky-attach-count">{files.length}</span>
                </h3>
                {files.length === 0 ? (
                  <p className="sky-attach-empty">All files here are already attached.</p>
                ) : (
                  files.map((f) => {
                    const on = listed.includes(f.name)
                    return (
                      <label key={f.name} className="sky-attach-row" data-listed={on ? '' : undefined}>
                        <Checkbox
                          checked={on || picked.has(f.name)}
                          disabled={on}
                          onChange={() => toggle(f.name)}
                          aria-label={f.name}
                        />
                        <span className="sky-file-ext">{extChip(f)}</span>
                        <span className="sky-attach-description">
                          <span className="sky-attach-name">{f.name}</span>
                          {!on && f.listedBy ? (
                            <span className="sky-attach-note">Attached to {f.listedBy.title}</span>
                          ) : null}
                        </span>
                        <span className="sky-file-size">{on ? 'Attached' : sizeLabel(f.size)}</span>
                      </label>
                    )
                  })
                )}
              </section>
            ),
          )}
        </div>
      )}
      {problem ? <p className="sky-rail-problem">{problem}</p> : null}
      <div className="sky-dialog-actions">
        <FileButton onChange={onBring} multiple>
          {(props) => (
            <Button variant="secondary" {...props}>
              From this Mac…
            </Button>
          )}
        </FileButton>
        <Button variant="secondary" onClick={onClose}>
          Cancel
        </Button>
        <Button variant="primary" disabled={picked.size === 0} onClick={() => onPick([...picked])}>
          {picked.size > 1 ? `Add ${picked.size} files` : 'Add'}
        </Button>
      </div>
    </div>
  )
  if (phone) {
    return (
      <Drawer opened={opened} onClose={onClose} position="bottom" size="auto" withCloseButton={false}>
        {body}
      </Drawer>
    )
  }
  return (
    <Modal opened={opened} onClose={onClose} centered size={520} withCloseButton={false}>
      {body}
    </Modal>
  )
}

const NOTE_MS = 8000

export interface AttachFilesController {
  busy: string | null
  problem: string | null
  attached: Attached[] | null
  take: (files: File[]) => Promise<void>
  pick: (names: string[]) => Promise<void>
  undo: () => Promise<void>
}

export function useAttachFiles({
  file,
  onAdd,
  onRemove,
  onAttached,
  beforeRename,
  onRenamed,
}: {
  file: string
  onAdd: (name: string, initial?: InitialAttachmentMetadata) => void | Promise<void>
  onRemove: (name: string) => void | Promise<void>
  /** Called once a drop or file-picker bring completes attaching files. */
  onAttached?: (attached: Attached[]) => void
  /** Flush pending edits before renaming an already-present photo or video on disk. */
  beforeRename?: () => Promise<void>
  /** Sync frontmatter and document view if an already-present photo or video was auto-renamed on drop. */
  onRenamed?: (result: MediaRenameResult) => void
}): AttachFilesController {
  const [busy, setBusy] = useState<string | null>(null)
  const [problem, setProblem] = useState<string | null>(null)
  const [attached, setAttached] = useState<Attached[] | null>(null)
  const activeFileRef = useRef(file)
  activeFileRef.current = file

  useEffect(() => {
    setBusy(null)
    setProblem(null)
    setAttached(null)
  }, [file])

  useEffect(() => {
    if (!attached) return
    const timer = window.setTimeout(() => setAttached(null), NOTE_MS)
    return () => window.clearTimeout(timer)
  }, [attached])

  const take = async (files: File[]) => {
    const targetFile = file
    if (files.length === 0 || busy || !targetFile) return
    setProblem(null)
    setAttached(null)
    const done: Attached[] = []
    try {
      for (const f of files) {
        const visual = isVisualMediaName(f.name)
        setBusy(visual ? `Adding & describing ${f.name}…` : `Adding ${f.name}…`)
        let result = await attachFile(f, targetFile, (fraction) => {
          if (activeFileRef.current === targetFile) {
            setBusy(`Copying ${f.name} · ${Math.round(fraction * 100)}%`)
          }
        })
        if (activeFileRef.current !== targetFile) return
        const initial: InitialAttachmentMetadata | undefined =
          result.locationRef || result.suggestedCaption
            ? {
                ...(result.locationRef ? { rel: [result.locationRef] } : {}),
                ...(result.suggestedCaption ? { caption: result.suggestedCaption } : {}),
              }
            : undefined
        await onAdd(result.name, initial)
        // If the photo or short video already sat in this day's attachments folder (for example after
        // being previously unlisted), still run capture prefixing + automatic describing on drop.
        if (result.already && visual) {
          setBusy(`Describing ${result.name}…`)
          try {
            await beforeRename?.()
            const res = await fetch(attachmentRenameHref(targetFile, result.name), {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify({ autoDescribe: true, autoSuffix: true, updateCaption: true }),
            })
            if (activeFileRef.current !== targetFile) return
            if (res.ok) {
              const data = (await res.json().catch(() => ({}))) as {
                oldFile?: string
                newFile?: string
                unchanged?: boolean
                frontmatter?: string | null
                suggestedCaption?: string
                captionUpdated?: boolean
              }
              if (!data.unchanged && data.newFile && data.newFile !== result.name) {
                const oldFile = data.oldFile ?? result.name
                result = {
                  ...result,
                  name: data.newFile,
                  namingStatus: 'described',
                  ...(data.suggestedCaption ? { suggestedCaption: data.suggestedCaption } : {}),
                }
                onRenamed?.({ oldFile, newFile: data.newFile, frontmatter: data.frontmatter })
              } else if (data.suggestedCaption) {
                result = { ...result, suggestedCaption: data.suggestedCaption }
                if (data.captionUpdated && data.frontmatter !== undefined) {
                  onRenamed?.({ oldFile: result.name, newFile: result.name, frontmatter: data.frontmatter })
                }
              }
              if (data.suggestedCaption && !data.captionUpdated) {
                await onAdd(result.name, { caption: data.suggestedCaption })
              }
            }
          } catch {
            // Keep the listed attachment as-is if post-list describing could not run.
          }
        }
        done.push(result)
      }
    } catch (err) {
      if (activeFileRef.current === targetFile) setProblem((err as Error).message)
    } finally {
      if (activeFileRef.current === targetFile) setBusy(null)
    }
    if (done.length > 0 && activeFileRef.current === targetFile) {
      setAttached(done)
      const fallbackError = done.find((a) => a.namingStatus === 'fallback' && a.namingError)?.namingError
      if (fallbackError) setProblem(`Auto-naming unavailable: ${fallbackError}`)
      onAttached?.(done)
    }
  }

  const pick = async (names: string[]) => {
    setProblem(null)
    try {
      for (const name of names) await onAdd(name)
      setAttached(names.map(listedOnly))
    } catch (err) {
      setProblem((err as Error).message)
    }
  }

  const undo = async () => {
    const items = attached ?? []
    setAttached(null)
    try {
      await undoAttach(items)
    } catch (err) {
      setProblem((err as Error).message)
      return
    }
    for (const a of items) if (a.moved) await onRemove(a.name)
  }

  return { busy, problem, attached, take, pick, undo }
}

/**
 * The pad under the document's files: drop anywhere on the Files section (or this pad), or open the dialog.
 * While a file is on its way the pad says so; after, a note says what happened and holds Undo for a moment.
 */
export function AttachFiles({
  file,
  day,
  listed,
  onAdd,
  onRemove,
  controller,
  dragging = false,
}: {
  /** The document's notebook path */
  file: string
  day?: string | null
  /** The names the document lists already */
  listed: string[]
  /** A file is beside the document now: list it */
  onAdd: (name: string, initial?: InitialAttachmentMetadata) => void | Promise<void>
  /** A move was undone: unlist it */
  onRemove: (name: string) => void | Promise<void>
  /** Optional shared controller owned by the parent Files section drop target */
  controller?: AttachFilesController
  /** Highlight state when files are being dragged over the enclosing Files section */
  dragging?: boolean
}) {
  const internal = useAttachFiles({ file, onAdd, onRemove })
  const active = controller ?? internal
  const [over, setOver] = useState(0)
  const [dialog, setDialog] = useState(false)
  const hasFiles = (event: DragEvent) => Array.from(event.dataTransfer?.types ?? []).includes('Files')

  const pick = (names: string[]) => {
    setDialog(false)
    void active.pick(names)
  }

  const bring = (files: File[]) => {
    setDialog(false)
    void active.take(files)
  }

  const drop = (event: DragEvent) => {
    if (controller || !hasFiles(event)) return
    event.preventDefault()
    setOver(0)
    void active.take(event.dataTransfer ? Array.from(event.dataTransfer.files) : [])
  }

  return (
    <div className="sky-rail-attach">
      <div
        className="sky-rail-pad"
        data-over={dragging || over > 0 ? '' : undefined}
        data-busy={active.busy ? '' : undefined}
        onDragEnter={controller ? undefined : (e) => hasFiles(e) && setOver((n) => n + 1)}
        onDragOver={
          controller
            ? undefined
            : (e) => {
                if (!hasFiles(e)) return
                e.preventDefault()
                e.dataTransfer.dropEffect = 'copy'
              }
        }
        onDragLeave={controller ? undefined : (e) => hasFiles(e) && setOver((n) => Math.max(0, n - 1))}
        onDrop={controller ? undefined : drop}
      >
        {active.busy ??
          (dragging ? (
            <span>Drop to attach to this document</span>
          ) : (
            <>
              <span className="sky-rail-drop-words">Drop a file here, or </span>
              <button type="button" className="sky-rail-choose" onClick={() => setDialog(true)}>
                choose files…
              </button>
            </>
          ))}
      </div>
      {active.problem ? <p className="sky-rail-problem">{active.problem}</p> : null}
      {active.attached ? (
        <p className="sky-rail-note">
          <span>{attachedLine(active.attached)}</span>
          {active.attached.some((a) => a.moved) ? (
            <button type="button" className="sky-rail-undo" onClick={() => void active.undo()}>
              Undo
            </button>
          ) : null}
        </p>
      ) : null}
      <AttachDialog
        file={file}
        day={day}
        listed={listed}
        opened={dialog}
        onClose={() => setDialog(false)}
        onPick={pick}
        onBring={bring}
      />
    </div>
  )
}
