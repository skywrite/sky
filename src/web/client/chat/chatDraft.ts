import { useEffect, useMemo, useSyncExternalStore } from 'react'
import { hasImageMarkup, type ImageMarkup } from '#universal/ai/imageMarkup.ts'
import { readDraftFiles, writeDraftFiles } from './chatDraftFiles.ts'

/** A reference file waiting on a draft. What it shows is read from the list it is in. */
export interface DraftReference {
  id: string
  title: string
}

interface DraftMetadata {
  text: string
  /** A synchronous revision prevents removed or accepted files from returning after a reload. */
  filesRevision: string | null
  references: DraftReference[]
}

interface DraftState extends DraftMetadata {
  files: File[]
  markups: ReadonlyMap<File, ImageMarkup>
  loading: boolean
  saving: boolean
  textError: string | null
  filesError: string | null
}

const drafts = new Map<string, Draft>()
const storageKey = (id: string) => `sky-chat-draft:${id}`
const isReference = (value: unknown): value is DraftReference =>
  typeof value === 'object' &&
  value !== null &&
  'id' in value &&
  typeof value.id === 'string' &&
  'title' in value &&
  typeof value.title === 'string'
const TEXT_ERROR = 'This draft could not be saved in this browser. Keep this tab open and retry.'
const FILES_ERROR = 'The attachments could not be saved. Keep this tab open and retry.'

class Draft {
  private state: DraftState
  private listeners = new Set<() => void>()
  private writes = Promise.resolve()

  constructor(private id: string) {
    let metadata: DraftMetadata = { text: '', filesRevision: null, references: [] }
    let textError: string | null = null
    try {
      const stored: unknown = JSON.parse(localStorage.getItem(storageKey(id)) ?? 'null')
      if (stored !== null) {
        if (
          typeof stored !== 'object' ||
          !('text' in stored) ||
          typeof stored.text !== 'string' ||
          !('filesRevision' in stored) ||
          (stored.filesRevision !== null && typeof stored.filesRevision !== 'string')
        )
          throw new Error('Invalid draft metadata')
        const references = 'references' in stored && Array.isArray(stored.references) ? stored.references : []
        metadata = {
          text: stored.text,
          filesRevision: stored.filesRevision,
          references: references.filter(isReference),
        }
      }
    } catch {
      textError = TEXT_ERROR
    }
    this.state = {
      ...metadata,
      files: [],
      markups: new Map(),
      loading: Boolean(metadata.filesRevision),
      saving: false,
      textError,
      filesError: null,
    }
    if (metadata.filesRevision) this.restoreFiles(metadata.filesRevision)
  }

  snapshot = () => this.state
  subscribe = (listener: () => void) => {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  private update(patch: Partial<DraftState>) {
    this.state = { ...this.state, ...patch }
    for (const listener of this.listeners) listener()
  }

  private restoreFiles(revision: string) {
    this.update({ loading: true, filesError: null })
    // A draft cleared while its files were loading stays cleared.
    void readDraftFiles(this.id, revision).then(
      ({ files, markups }) => {
        if (this.state.filesRevision === revision) this.update({ files, markups, loading: false })
      },
      () => {
        if (this.state.filesRevision === revision)
          this.update({
            loading: false,
            filesError: 'Saved attachments could not be restored. Retry, or reattach the files before sending.',
          })
      },
    )
  }

  private saveMetadata() {
    try {
      const { text, filesRevision, references } = this.state
      if (text || filesRevision || references.length > 0)
        localStorage.setItem(storageKey(this.id), JSON.stringify({ text, filesRevision, references }))
      else localStorage.removeItem(storageKey(this.id))
      this.update({ textError: null })
    } catch {
      this.update({ textError: TEXT_ERROR })
    }
  }

  private saveFiles() {
    const { files, filesRevision, markups } = this.state
    this.update({ saving: true, filesError: null })
    // Add, remove and acceptance must reach storage in that order, including after navigation.
    this.writes = this.writes
      .catch(() => {})
      .then(() => {
        // Fast typing need not clone every photo for an already superseded revision.
        if (this.state.filesRevision === filesRevision) return writeDraftFiles(this.id, filesRevision, files, markups)
      })
    void this.writes.then(
      () => {
        if (this.state.filesRevision === filesRevision) this.update({ saving: false })
      },
      () => {
        if (this.state.filesRevision === filesRevision)
          this.update({ saving: false, filesError: files.length ? FILES_ERROR : null })
      },
    )
  }

  setText = (text: string) => {
    this.update({ text })
    // Text is small: save in the input event, with no debounce that a refresh could interrupt.
    this.saveMetadata()
  }

  setReferences = (references: DraftReference[]) => {
    this.update({ references })
    this.saveMetadata()
  }

  setFiles = (change: (files: File[]) => File[]) => {
    if (this.state.loading) return
    const files = change(this.state.files)
    if (files.length === this.state.files.length && files.every((file, index) => file === this.state.files[index]))
      return
    this.update({
      files,
      markups: new Map([...this.state.markups].filter(([file]) => files.includes(file))),
      filesRevision: files.length ? crypto.randomUUID() : null,
    })
    this.saveMetadata()
    this.saveFiles()
  }

  setMarkup = (file: File, markup: ImageMarkup) => {
    if (this.state.loading || !this.state.files.includes(file)) return
    const markups = new Map(this.state.markups)
    if (hasImageMarkup(markup)) markups.set(file, markup)
    else markups.delete(file)
    this.update({ markups, filesRevision: crypto.randomUUID() })
    this.saveMetadata()
    this.saveFiles()
  }

  accepted = (text: string, files: File[], references: DraftReference[] = []) => {
    if (this.state.text === text) this.setText('')
    if (references.length > 0) this.setReferences(this.state.references.filter((each) => !references.includes(each)))
    this.setFiles((pending) => pending.filter((file) => !files.includes(file)))
  }

  /** The thread is gone: nothing drafted for it stays in this browser. */
  clear = () => {
    this.update({
      text: '',
      files: [],
      markups: new Map(),
      filesRevision: null,
      references: [],
      loading: false,
      textError: null,
      filesError: null,
    })
    this.saveMetadata()
    this.saveFiles()
  }

  retry = () => {
    this.saveMetadata()
    // A failed read is not an empty attachment draft: never overwrite it on retry.
    if (this.state.filesRevision && this.state.files.length === 0) this.restoreFiles(this.state.filesRevision)
    else if (this.state.filesRevision) this.saveFiles()
  }
}

function draftFor(id: string): Draft {
  let draft = drafts.get(id)
  if (!draft) {
    draft = new Draft(id)
    drafts.set(id, draft)
  }
  return draft
}

/** A page can offer a conversation in the composer; sending remains the person's action. */
export function stageChatDraft(id: string, text: string, references: DraftReference[] = []): string | null {
  const draft = draftFor(id)
  draft.setText(text)
  if (references.length > 0) draft.setReferences(references)
  return draft.snapshot().textError
}

const pendingSends = new Map<string, string>()
const pendingReplies = new Map<string, { turn: number; key: string }>()

/**
 * Hand off a message the person just submitted from the saved-chat view so the
 * live thread sends it immediately once it finishes loading.
 */
export function stagePendingSend(id: string, text: string): void {
  const trimmed = text.trim()
  if (trimmed) pendingSends.set(id, trimmed)
}

/** Consume any pending auto-send staged for this thread (one-shot). */
export function takePendingSend(id: string): string | null {
  const text = pendingSends.get(id) ?? null
  if (text !== null) pendingSends.delete(id)
  return text
}

/** Hand off a reply-thread open request when transitioning from the saved-chat view. */
export function stagePendingReply(id: string, point: { turn: number; key: string }): void {
  pendingReplies.set(id, point)
}

/** Consume any pending reply-thread open request staged for this thread (one-shot). */
export function takePendingReply(id: string): { turn: number; key: string } | null {
  const point = pendingReplies.get(id) ?? null
  if (point !== null) pendingReplies.delete(id)
  return point
}

/** A thread the service has ended takes its draft, text and attachments, with it. */
export function clearChatDraft(id: string): void {
  draftFor(id).clear()
}

/** An unsent question can be the only record of a chat before the first turn. */
export function hasChatDraft(id: string): boolean {
  const { text, filesRevision, references } = draftFor(id).snapshot()
  return Boolean(text || filesRevision || references.length)
}

export function useChatDraft(id: string) {
  const draft = useMemo(() => draftFor(id), [id])
  const state = useSyncExternalStore(draft.subscribe, draft.snapshot)
  useEffect(() => {
    const beforeUnload = (event: BeforeUnloadEvent) => {
      const current = draft.snapshot()
      if (
        (current.saving && current.files.length > 0) ||
        ((current.text || current.filesRevision || current.references.length > 0) &&
          (current.textError || current.filesError))
      ) {
        event.preventDefault()
        event.returnValue = ''
      }
    }
    window.addEventListener('beforeunload', beforeUnload)
    return () => window.removeEventListener('beforeunload', beforeUnload)
  }, [draft])
  return {
    text: state.text,
    files: state.files,
    /** Reference files attached to this draft, ahead of its files */
    references: state.references,
    markups: state.markups,
    loading: state.loading,
    saving: state.saving,
    error: state.textError ?? state.filesError,
    missingFiles: Boolean(state.filesRevision && !state.loading && state.files.length === 0),
    /** Something is drafted for this thread: text, or attachments kept in this browser. */
    present: Boolean(state.text || state.filesRevision || state.references.length > 0),
    setText: draft.setText,
    setFiles: draft.setFiles,
    setReferences: draft.setReferences,
    setMarkup: draft.setMarkup,
    accepted: draft.accepted,
    retry: draft.retry,
  }
}

export type ChatDraft = ReturnType<typeof useChatDraft>
