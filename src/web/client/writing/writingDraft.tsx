import { Button, Select, Textarea, UnstyledButton } from '@mantine/core'
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { addressLabel, combineEmailDraft, emailDraftParts } from '#lib/messaging/email.ts'
import {
  currentDraftVersion,
  supportsReviewedSend,
  type WritingDraft,
  type WritingDraftView,
} from '#lib/writingVoice/draftTypes.ts'
import { MAX_WRITING_CHARS } from '#lib/writingVoice/types.ts'
import { toolDisplayName } from '#universal/ai/toolDisplay.ts'
import { MarkdownField } from '../editor/markdownEditor.tsx'
import { renderStatic } from '../editor/wysiwyg/render.ts'
import { RenderedHtml } from '../lib/renderedHtml.tsx'
import { BeeperReceipt } from './BeeperReceipt.tsx'
import { DraftHeading } from './DraftHeading.tsx'
import { DraftReviseTray, type ReviseChip } from './DraftReviseTray.tsx'
import { DraftSelectionMenu, type DraftSelectionAnchor } from './DraftSelectionMenu.tsx'
import { writerLabel } from './writerLabel.ts'
import { writingDraftDiffHtml } from './writingDraftDiff.ts'
import { WritingVoiceQuestions } from './writingVoice.tsx'
import './writingDraft.css'

type Edit = { revision: number; text: string; explanation: string }
const editKey = (draftId: string) => `sky-writing-edit:${draftId}`

function savedEdit(key: string): Edit | null {
  try {
    const value = JSON.parse(localStorage.getItem(key) ?? 'null') as Edit | null
    return value &&
      Number.isSafeInteger(value.revision) &&
      typeof value.text === 'string' &&
      typeof value.explanation === 'string'
      ? value
      : null
  } catch {
    return null
  }
}

const icons = {
  edit: 'm15 5 4 4 M4 20l4.5-1L21 6.5a1.5 1.5 0 0 0 0-2L19.5 3a1.5 1.5 0 0 0-2 0L5 15.5Z',
  revise:
    'm12 3 1.9 4.6L18.5 9.5l-4.6 1.9L12 16l-1.9-4.6L5.5 9.5l4.6-1.9L12 3Z M19 16l.8 2 2 .8-2 .8-.8 2-.8-2-2-.8 2-.8.8-2Z',
  discuss: 'M21 12a9 9 0 0 1-9 9 10 10 0 0 1-4-.9L3 21l1-5a9 9 0 1 1 17-4Z M8 10h8m-8 4h5',
  copy: 'M11 9h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2h-8a2 2 0 0 1-2-2v-8a2 2 0 0 1 2-2Z M5 15a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2',
  undo: 'm8 4-5 5 5 5 M3 9h12a5.5 5.5 0 0 1 0 11h-5',
  accept: 'm5 12 4 4L19 6',
}

function DraftIcon({ name }: { name: keyof typeof icons }) {
  return (
    <svg
      width="16"
      height="16"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.75"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d={icons[name]} />
    </svg>
  )
}

export function WritingDraftEditor<T extends WritingDraft>({
  anchor,
  unsaved = false,
  failedEdit,
  mutate,
  onEditingChange,
  draft,
  disabled = false,
  onChange,
  onAsk,
  onRewrite,
  rewriting = false,
  onStopRewrite,
  rewriteChips,
  editableSubject = false,
  attachmentsBar,
  sendControls,
}: {
  anchor?: string
  /** No record exists yet. The first action saves one, and its id may differ from the one shown. */
  unsaved?: boolean
  failedEdit?: WritingDraftView['failedEdit']
  mutate: (body: unknown, signal?: AbortSignal) => Promise<T>
  onEditingChange?: (editing: boolean) => void
  draft: T
  disabled?: boolean
  onChange: (draft: T) => void
  onAsk?: (draft: T) => void
  /** Run an inline Ghostwriter revision right inside the draft card. */
  onRewrite?: (instruction: string, selection?: string, signal?: AbortSignal) => Promise<T | void> | void
  rewriting?: boolean
  onStopRewrite?: () => void
  rewriteChips?: readonly ReviseChip[]
  /** Show a first-class Subject header row synced with a new email draft's leading Subject line. */
  editableSubject?: boolean
  /** Optional attachments strip rendered directly above the toolbar for email drafts. */
  attachmentsBar?: ReactNode
  sendControls?: (disabled: boolean) => ReactNode
}) {
  const current = currentDraftVersion(draft)
  const previous = draft.versions.length > 1 ? draft.versions.at(-2) : undefined
  const key = editKey(draft.id)
  const [retry, setRetry] = useState<AbortController | null>(null)
  const [localRewrite, setLocalRewrite] = useState<AbortController | null>(null)
  const [edit, setEdit] = useState<Edit | null>(() => savedEdit(key))
  const [noteOpen, setNoteOpen] = useState(() => Boolean(savedEdit(key)?.explanation))
  useEffect(() => {
    onEditingChange?.(edit !== null)
    return () => onEditingChange?.(false)
  }, [edit !== null, onEditingChange])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [copied, setCopied] = useState(false)
  const [history, setHistory] = useState(false)
  const [showChanges, setShowChanges] = useState(false)
  const [revising, setRevising] = useState(false)
  const [reviseSelection, setReviseSelection] = useState<string | null>(null)
  const [selectionMenu, setSelectionMenu] = useState<DraftSelectionAnchor | null>(null)
  const [selected, setSelected] = useState<number | null>(null)
  const bodyRef = useRef<HTMLDivElement>(null)
  const autoShowChanges = useRef(false)
  const lastRevision = useRef(draft.revision)

  const emailParts = useMemo(
    () => (editableSubject ? emailDraftParts(current.text) : { subject: '', body: current.text }),
    [editableSubject, current.text],
  )
  const [subjectInput, setSubjectInput] = useState(emailParts.subject)
  useEffect(() => {
    setSubjectInput(emailParts.subject)
  }, [emailParts.subject, draft.revision])
  const html = useMemo(() => renderStatic(emailParts.body), [emailParts.body])
  const version = draft.versions.find((v) => v.version === selected) ?? current
  const versionHtml = useMemo(() => renderStatic(version.text), [version.text])
  const canCompare = Boolean(previous && previous.text !== current.text)
  const forwardDiffHtml = useMemo(
    () =>
      showChanges && previous && previous.text !== current.text
        ? writingDraftDiffHtml(previous.text, current.text)
        : '',
    [showChanges, previous, current.text],
  )
  const comparisonHtml = useMemo(
    () => (history && version.text !== current.text ? writingDraftDiffHtml(version.text, current.text) : ''),
    [history, current.text, version.text],
  )
  const historyId = `${anchor ?? `writing-draft-${draft.id}`}-history`
  const isRewriting = rewriting || localRewrite !== null
  const isBusy = busy || isRewriting

  // Reveal the forward diff automatically right after an inline rewrite lands.
  useEffect(() => {
    if (draft.revision !== lastRevision.current) {
      lastRevision.current = draft.revision
      setSelectionMenu(null)
      if (autoShowChanges.current) {
        autoShowChanges.current = false
        setShowChanges(true)
        setHistory(false)
        setReviseSelection(null)
      }
    }
  }, [draft.revision])

  useEffect(() => {
    if (!canCompare && showChanges) setShowChanges(false)
  }, [canCompare, showChanges])

  // Sky is still working on an edit: no lesson yet, no failure, and no question waiting for the owner.
  const learning = draft.versions.some(
    (v) =>
      v.accepted &&
      v.learnFrom &&
      !v.learningDone &&
      !v.folded &&
      !v.lesson &&
      !v.learningError &&
      !(v.question && !v.answer),
  )
  const learningError = draft.versions.find((v) => !v.learningDone && !v.folded && v.learningError)?.learningError
  // The editor reads its body once per mount: a body edit from another frame or tab remounts it.
  const written = useRef(edit?.text)
  const bodyOf = (text: string | undefined) =>
    text !== undefined && editableSubject ? emailDraftParts(text).body : text
  const writtenBody = useRef(bodyOf(edit?.text))
  const [editorKey, setEditorKey] = useState(0)
  const remember = (value: Edit | null) => {
    written.current = value?.text
    writtenBody.current = bodyOf(value?.text)
    setEdit(value)
    try {
      if (value) localStorage.setItem(key, JSON.stringify(value))
      else localStorage.removeItem(key)
      window.dispatchEvent(new CustomEvent('sky-writing-edit', { detail: key }))
    } catch {
      setError('This browser could not keep your unsaved edit. Keep this page open until it is saved.')
    }
  }
  useEffect(() => {
    const sync = (event: Event) => {
      const changed = event instanceof StorageEvent ? event.key : (event as CustomEvent<string>).detail
      if (changed !== key) return
      const next = savedEdit(key)
      const nextBody = bodyOf(next?.text)
      if (nextBody !== writtenBody.current) {
        writtenBody.current = nextBody
        setEditorKey((value) => value + 1)
      }
      written.current = next?.text
      setEdit(next)
      if (next?.explanation) setNoteOpen(true)
    }
    window.addEventListener('storage', sync)
    window.addEventListener('sky-writing-edit', sync)
    return () => {
      window.removeEventListener('storage', sync)
      window.removeEventListener('sky-writing-edit', sync)
    }
  }, [key, editableSubject])
  useEffect(() => {
    if (!edit) return
    const leaving = (event: BeforeUnloadEvent) => {
      event.preventDefault()
      event.returnValue = ''
    }
    window.addEventListener('beforeunload', leaving)
    return () => window.removeEventListener('beforeunload', leaving)
  }, [edit !== null])
  useEffect(() => {
    if (!copied) return
    const timer = setTimeout(() => setCopied(false), 1800)
    return () => clearTimeout(timer)
  }, [copied])
  useEffect(() => () => localRewrite?.abort(), [localRewrite])

  // Clear the floating selection popover when selection collapses or the user clicks elsewhere.
  useEffect(() => {
    if (!selectionMenu) return
    const clear = () => {
      const sel = window.getSelection()
      if (!sel || sel.isCollapsed || !sel.toString().trim()) setSelectionMenu(null)
    }
    const onPointerDown = (event: MouseEvent) => {
      const target = event.target as HTMLElement | null
      if (!target?.closest('.sky-writing-selection-menu') && !bodyRef.current?.contains(target)) {
        setSelectionMenu(null)
      }
    }
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key === 'Escape') setSelectionMenu(null)
    }
    document.addEventListener('selectionchange', clear)
    document.addEventListener('mousedown', onPointerDown)
    window.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('selectionchange', clear)
      document.removeEventListener('mousedown', onPointerDown)
      window.removeEventListener('keydown', onKeyDown)
    }
  }, [selectionMenu !== null])

  const act = async (body: unknown, saved = false, signal?: AbortSignal) => {
    if (isBusy || disabled) return
    setBusy(true)
    setError('')
    try {
      const next = await mutate(body, signal)
      onChange(next)
      if (saved) remember(null)
      return next
    } catch (problem) {
      setError(signal?.aborted ? 'Canceled.' : (problem as Error).message)
      return undefined
    } finally {
      setBusy(false)
    }
  }

  const ask = async () => {
    const next = unsaved ? await act({ action: 'adopt' }) : draft
    if (next) {
      setRevising(false)
      onAsk?.(next)
    }
  }

  const runRewrite = async (instruction: string, selection?: string) => {
    if (!onRewrite || isBusy || disabled) return
    setError('')
    setSelectionMenu(null)
    autoShowChanges.current = true
    const controller = new AbortController()
    setLocalRewrite(controller)
    try {
      const next = await onRewrite(instruction, selection, controller.signal)
      if (next) onChange(next)
    } catch (problem) {
      autoShowChanges.current = false
      if (!controller.signal.aborted)
        setError(problem instanceof Error ? problem.message : 'Ghostwriter could not revise this draft.')
    } finally {
      setLocalRewrite((currentController) => (currentController === controller ? null : currentController))
    }
  }

  const stopRewrite = () => {
    autoShowChanges.current = false
    localRewrite?.abort()
    onStopRewrite?.()
  }

  const handleBodyMouseUp = () => {
    if (!onRewrite || edit || showChanges || isBusy || disabled) return
    const host = bodyRef.current
    const sel = window.getSelection()
    const text = sel?.toString().trim() ?? ''
    if (!host || !sel || sel.isCollapsed || text.length < 4 || !sel.rangeCount) {
      if (selectionMenu) setSelectionMenu(null)
      return
    }
    const range = sel.getRangeAt(0)
    if (!host.contains(range.commonAncestorContainer)) return
    const rect = range.getBoundingClientRect()
    const hostRect = host.getBoundingClientRect()
    if (!rect.width && !rect.height) return
    const x = Math.min(Math.max(rect.left - hostRect.left + rect.width / 2, 108), Math.max(108, hostRect.width - 108))
    const y = Math.max(rect.top - hostRect.top - 10, 42)
    setSelectionMenu({ text, x, y })
  }

  const startEdit = () => {
    setShowChanges(false)
    setHistory(false)
    setRevising(false)
    setSelectionMenu(null)
    setNoteOpen(false)
    remember({ revision: draft.revision, text: current.text, explanation: '' })
  }

  const save = (revision: number) => {
    setNoteOpen(false)
    void act({ action: 'edit', revision, text: edit!.text, explanation: edit!.explanation }, true)
  }

  const cancelEdit = () => {
    remember(null)
    setNoteOpen(false)
    setError('')
  }

  const tooLong = !!edit && edit.text.length > MAX_WRITING_CHARS
  // The editor can end the text with a newline; the edit keeps the ending its version had.
  const ending = edit ? (draft.versions.find((v) => v.version === edit.revision) ?? current).text.match(/\n*$/)![0] : ''
  const withDelivery = !!sendControls && supportsReviewedSend(draft)
  const confirmedDeliveries = current.deliveries?.filter((d) => d.url || d.beeperMessageID) ?? []
  const latestConfirmed = withDelivery ? confirmedDeliveries.at(-1) : undefined
  const editParts = edit && editableSubject ? emailDraftParts(edit.text) : null
  const commitSubject = () => {
    const nextSubject = subjectInput.trim().replace(/[\r\n]+/g, ' ')
    if (nextSubject === emailParts.subject || isBusy || disabled) {
      setSubjectInput(emailParts.subject)
      return
    }
    const combined = combineEmailDraft(nextSubject, emailParts.body)
    if (combined.length > MAX_WRITING_CHARS) {
      setError(`This draft is over ${MAX_WRITING_CHARS.toLocaleString('en-US')} characters. Shorten it to save.`)
      return
    }
    void act({ action: 'edit', revision: draft.revision, text: combined, explanation: '' })
  }
  const canSaveEdit = Boolean(
    edit &&
    !isBusy &&
    !disabled &&
    (editParts ? editParts.body.trim() : edit.text.trim()) &&
    !tooLong &&
    edit.revision === draft.revision,
  )
  const versionTooltip = [
    `Version ${draft.revision}`,
    current.author === 'you'
      ? 'Your edit'
      : current.agentModel
        ? `${toolDisplayName('me_voice')} · ${writerLabel(current.agentModel)}`
        : toolDisplayName('me_voice'),
  ].join(' · ')

  const versionButton = (
    <Button
      size="sm"
      className="sky-writing-version-btn"
      aria-label={`Versions · ${draft.revision}`}
      aria-expanded={history}
      aria-controls={historyId}
      title={versionTooltip}
      rightSection={
        <svg
          className="sky-writing-draft-caret"
          width="14"
          height="14"
          viewBox="0 0 16 16"
          fill="none"
          aria-hidden="true"
        >
          <path d="m3 6 5 5 5-5" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      }
      onClick={() => {
        if (!history) {
          setSelected(Math.max(1, draft.revision - 1))
          setShowChanges(false)
        }
        setHistory(!history)
      }}
    >
      <span className="sky-writing-draft-version">
        v{draft.revision}
        {current.author === 'you' ? ' · Edited' : ''}
      </span>
    </Button>
  )

  const headerControls = !edit ? (
    <div className="sky-writing-versions">
      {draft.revision > 1 && (
        <Button
          size="sm"
          className="sky-writing-undo-btn"
          aria-label="Undo"
          title={`Undo to v${draft.revision - 1}`}
          disabled={isBusy || disabled}
          onClick={() => {
            setShowChanges(false)
            void act({ action: 'restore', revision: draft.revision, version: draft.revision - 1 })
          }}
        >
          <DraftIcon name="undo" />
        </Button>
      )}
      {canCompare && previous && (
        <UnstyledButton
          type="button"
          className="sky-writing-changes-toggle"
          aria-pressed={showChanges}
          title={`Compare v${previous.version} to v${draft.revision}`}
          disabled={isBusy}
          onClick={() => {
            setHistory(false)
            setSelectionMenu(null)
            setShowChanges((open) => !open)
          }}
        >
          <span className="sky-writing-changes-dot" data-fresh={!current.accepted || undefined} aria-hidden="true" />
          <span>Changes</span>
        </UnstyledButton>
      )}
      {versionButton}
    </div>
  ) : (
    <span className="sky-writing-draft-version">Editing v{draft.revision}</span>
  )

  const historyPanel = history && !edit && (
    <div className="sky-writing-draft-history" id={historyId}>
      <div className="sky-writing-history-head">
        <Select
          label="Version history"
          value={String(version.version)}
          onChange={(value) => setSelected(Number(value))}
          allowDeselect={false}
          data={draft.versions.toReversed().map((v) => ({
            value: String(v.version),
            label: [
              `Version ${v.version}`,
              v.author === 'you' ? 'You' : v.agentModel ? writerLabel(v.agentModel) : 'Sky',
              v.restoredFrom && `Restored from ${v.restoredFrom}`,
              v.version === draft.revision && 'Current',
            ]
              .filter(Boolean)
              .join(' · '),
          }))}
        />
        <span className="sky-writing-history-attribution">
          {version.author === 'you'
            ? 'Edited by you'
            : version.agentModel
              ? `Written with ${writerLabel(version.agentModel)}`
              : `Written by ${toolDisplayName('me_voice')}`}
        </span>
      </div>
      {comparisonHtml ? (
        <div className="sky-writing-draft-comparison" role="region" aria-label="Changes from selected version">
          <p className="sky-writing-draft-comparison-title">
            Changes from v{version.version} → v{draft.revision}
          </p>
          <p className="sky-writing-draft-diff-legend">
            <span className="sky-writing-draft-removed">Removed</span>
            <span className="sky-writing-draft-added">Added</span>
          </p>
          <RenderedHtml className="sky-writing-draft-diff" html={comparisonHtml} />
        </div>
      ) : (
        <>
          <p className="sky-writing-draft-reason">
            {version.version === draft.revision
              ? draft.revision === 1
                ? 'This is the first version. Revisions will appear here for comparison.'
                : 'This is the current version. Choose an earlier version to compare.'
              : 'This version has the same text as the current draft.'}
          </p>
          <RenderedHtml className="sky-rendered" html={versionHtml} />
        </>
      )}
      {(version.explanation || version.direction) && (
        <p className="sky-writing-draft-reason">
          <strong>Direction:</strong> {version.explanation || version.direction}
        </p>
      )}
      {version.version !== draft.revision && (
        <Button
          size="sm"
          disabled={isBusy || disabled || version.text === current.text}
          onClick={() => {
            setHistory(false)
            void act({ action: 'restore', revision: draft.revision, version: version.version })
          }}
        >
          Restore version {version.version}
        </Button>
      )}
    </div>
  )

  return (
    <section
      className="sky-writing-draft"
      data-delivery={withDelivery || undefined}
      data-sent={latestConfirmed ? true : undefined}
      data-editing={edit ? true : undefined}
      data-revising={revising && !edit ? true : undefined}
      data-generating={isRewriting || undefined}
      id={anchor ?? `writing-draft-${draft.id}`}
      aria-label={`Draft${draft.input.recipient ? ` to ${draft.input.recipient}` : ''}`}
    >
      <header className="sky-writing-draft-head">
        <DraftHeading input={draft.input} />
        {headerControls}
      </header>
      {historyPanel}
      {showChanges && previous && forwardDiffHtml && !edit && (
        <div className="sky-writing-diff-strip" role="region" aria-label="Latest changes">
          <div className="sky-writing-diff-meta">
            <strong>
              Changes from v{previous.version} → v{draft.revision}
            </strong>
            {current.direction && <span className="sky-writing-diff-dir">· “{current.direction}”</span>}
            <span className="sky-writing-draft-diff-legend">
              <span className="sky-writing-draft-removed">Removed</span>
              <span className="sky-writing-draft-added">Added</span>
            </span>
          </div>
          <div className="sky-writing-diff-actions">
            <Button
              size="compact-sm"
              disabled={isBusy || disabled}
              onClick={() => {
                setShowChanges(false)
                void act({ action: 'restore', revision: draft.revision, version: previous.version })
              }}
            >
              Revert to v{previous.version}
            </Button>
            {draft.revision > 1 && !current.accepted ? (
              <Button
                size="compact-sm"
                variant="primary-quiet"
                disabled={isBusy || disabled}
                onClick={() => {
                  setShowChanges(false)
                  void act({ action: 'accept', revision: draft.revision })
                }}
              >
                Keep
              </Button>
            ) : (
              <Button size="compact-sm" variant="primary-quiet" onClick={() => setShowChanges(false)}>
                Done
              </Button>
            )}
          </div>
        </div>
      )}
      {editableSubject && !showChanges && (
        <div className="sky-writing-subject-row">
          <label className="sky-writing-subject-label" htmlFor={`${anchor ?? `writing-draft-${draft.id}`}-subject`}>
            Subject
          </label>
          <input
            id={`${anchor ?? `writing-draft-${draft.id}`}-subject`}
            className="sky-writing-subject-input"
            type="text"
            maxLength={300}
            autoComplete="off"
            aria-label="Email subject"
            placeholder="Add a subject…"
            disabled={isBusy || disabled}
            value={editParts ? editParts.subject : subjectInput}
            onChange={(event) => {
              const value = event.currentTarget.value
              if (edit && editParts) {
                remember({ ...edit, text: combineEmailDraft(value, editParts.body) })
              } else {
                setSubjectInput(value)
              }
            }}
            onBlur={() => {
              if (!edit) commitSubject()
            }}
            onKeyDown={(event) => {
              if (event.nativeEvent.isComposing) return
              if (edit) {
                if ((event.metaKey || event.ctrlKey) && event.key === 'Enter' && canSaveEdit) {
                  event.preventDefault()
                  event.stopPropagation()
                  save(edit.revision)
                } else if (event.key === 'Escape' && !isBusy) {
                  event.preventDefault()
                  event.stopPropagation()
                  cancelEdit()
                }
                return
              }
              if (event.key === 'Enter') {
                event.preventDefault()
                event.currentTarget.blur()
              } else if (event.key === 'Escape') {
                event.preventDefault()
                setSubjectInput(emailParts.subject)
                event.currentTarget.blur()
              }
            }}
          />
        </div>
      )}
      {edit ? (
        <div
          className="sky-writing-draft-edit"
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing) return
            if ((event.metaKey || event.ctrlKey) && event.key === 'Enter' && canSaveEdit) {
              event.preventDefault()
              event.stopPropagation()
              save(edit.revision)
            } else if (event.key === 'Escape' && !isBusy) {
              event.preventDefault()
              event.stopPropagation()
              cancelEdit()
            }
          }}
        >
          <MarkdownField
            key={editorKey}
            className="sky-writing-draft-editor"
            initial={editParts ? editParts.body : edit.text}
            label="Edit draft text"
            disabled={isBusy}
            onChange={(text) => {
              const nextBody = text.replace(/\n*$/, ending)
              if (editableSubject) {
                const currentSubject = emailDraftParts(written.current ?? edit.text).subject
                remember({ ...edit, text: combineEmailDraft(currentSubject, nextBody) })
              } else {
                remember({ ...edit, text: nextBody })
              }
            }}
          />
          {tooLong && (
            <p className="sky-writing-draft-conflict" role="status">
              This draft is over {MAX_WRITING_CHARS.toLocaleString('en-US')} characters. Shorten it to save.
            </p>
          )}
          {noteOpen ? (
            <Textarea
              autoFocus={!edit.explanation}
              label="Why I changed this (optional)"
              placeholder="What should Sky learn from this edit?"
              autosize
              minRows={2}
              maxLength={4000}
              value={edit.explanation}
              disabled={isBusy}
              onChange={(event) => remember({ ...edit, explanation: event.currentTarget.value })}
            />
          ) : (
            <UnstyledButton
              type="button"
              className="sky-writing-note-toggle"
              aria-expanded={false}
              disabled={isBusy}
              onClick={() => setNoteOpen(true)}
            >
              + Add a note for Sky
            </UnstyledButton>
          )}
          {edit.revision !== draft.revision && (
            <div className="sky-writing-draft-conflict" role="status">
              <p>A newer version was saved while you were editing. Your text is still here.</p>
              <Button
                size="sm"
                onClick={() => {
                  setSelected(draft.revision)
                  setHistory(true)
                }}
              >
                Compare with latest
              </Button>
              <Button
                size="sm"
                disabled={isBusy || disabled || !edit.text.trim() || tooLong}
                onClick={() => save(draft.revision)}
              >
                Use my edit over version {draft.revision}
              </Button>
            </div>
          )}
          <div className="sky-writing-edit-footer">
            <span className="sky-writing-kbd-hint">⌘↵ to save · Esc to cancel</span>
            <div className="sky-writing-draft-actions">
              <Button size="sm" disabled={isBusy} onClick={cancelEdit}>
                Cancel
              </Button>
              <Button
                variant="primary"
                size="sm"
                disabled={!canSaveEdit}
                loading={isBusy}
                onClick={() => save(edit.revision)}
              >
                Save edit
              </Button>
            </div>
          </div>
        </div>
      ) : (
        <>
          <div className="sky-writing-draft-body" ref={bodyRef} onMouseUp={handleBodyMouseUp}>
            {isRewriting && (
              <span className="sky-writing-generating" role="status">
                <span className="sky-writing-pulse" aria-hidden="true" />
                Ghostwriter is revising…
              </span>
            )}
            {showChanges && forwardDiffHtml ? (
              <RenderedHtml className="sky-writing-draft-diff" html={forwardDiffHtml} />
            ) : (
              <RenderedHtml className="sky-rendered" html={html} />
            )}
            {selectionMenu && onRewrite && !showChanges && !isRewriting && (
              <DraftSelectionMenu
                anchor={selectionMenu}
                onRevise={(text) => {
                  setSelectionMenu(null)
                  setReviseSelection(text)
                  setRevising(true)
                }}
                onShorten={(text) => {
                  setSelectionMenu(null)
                  setReviseSelection(text)
                  void runRewrite('Make this part shorter and tighter.', text)
                }}
              />
            )}
          </div>
          {failedEdit && (
            <div className="sky-writing-draft-retry">
              <p role="status">
                Version {draft.revision} is available. Ghostwriter could not apply this edit. {failedEdit.error}
              </p>
              <p>{failedEdit.instruction}</p>
              {retry ? (
                <Button size="sm" onClick={() => retry.abort()}>
                  Stop retry
                </Button>
              ) : (
                <Button
                  size="sm"
                  disabled={isBusy || disabled}
                  onClick={async () => {
                    const controller = new AbortController()
                    setRetry(controller)
                    try {
                      await act(
                        { action: 'retry-edit', callId: failedEdit.callId, revision: draft.revision },
                        false,
                        controller.signal,
                      )
                    } finally {
                      setRetry(null)
                    }
                  }}
                >
                  Retry this edit
                </Button>
              )}
            </div>
          )}
          {attachmentsBar}
          <div className={withDelivery ? 'sky-writing-toolbar' : 'sky-writing-draft-actions'}>
            <div className="sky-writing-tools">
              <Button
                size="sm"
                className="sky-writing-tool-edit"
                disabled={isBusy || disabled}
                aria-label="Edit"
                title="Edit"
                leftSection={<DraftIcon name="edit" />}
                onClick={startEdit}
              >
                Edit
              </Button>
              {onRewrite ? (
                <Button
                  size="sm"
                  className="sky-writing-tool-revise"
                  disabled={isBusy || disabled}
                  aria-label="Revise"
                  aria-pressed={revising}
                  title="Revise with Ghostwriter"
                  leftSection={<DraftIcon name="revise" />}
                  onClick={() => {
                    setSelectionMenu(null)
                    setRevising((open) => {
                      if (open) setReviseSelection(null)
                      return !open
                    })
                  }}
                >
                  Revise
                </Button>
              ) : (
                onAsk && (
                  <Button
                    size="sm"
                    className="sky-writing-tool-revise"
                    disabled={isBusy || disabled}
                    aria-label="Work on this…"
                    title="Work on this…"
                    leftSection={<DraftIcon name="discuss" />}
                    onClick={() => void ask()}
                  >
                    Work on this…
                  </Button>
                )
              )}
              <Button
                size="sm"
                className="sky-writing-tool-copy"
                aria-label={copied ? 'Copied' : 'Copy'}
                title={copied ? 'Copied' : 'Copy'}
                leftSection={<DraftIcon name={copied ? 'accept' : 'copy'} />}
                onClick={() => {
                  void navigator.clipboard
                    .writeText(current.text)
                    .then(() => {
                      setCopied(true)
                      if (!unsaved && !isBusy && !disabled && draft.revision > 1 && !current.accepted) {
                        void act({ action: 'accept', revision: draft.revision })
                      }
                    })
                    .catch(() => setError('Copy failed. You can select and copy the draft text.'))
                }}
              >
                {copied ? 'Copied' : 'Copy'}
              </Button>
            </div>
            {withDelivery ? sendControls(isBusy || disabled) : null}
          </div>
          {revising && onRewrite && (
            <DraftReviseTray
              chips={rewriteChips}
              selection={reviseSelection}
              onClearSelection={() => setReviseSelection(null)}
              busy={isRewriting}
              disabled={disabled}
              onRewrite={(instruction, selection) => void runRewrite(instruction, selection)}
              onStop={isRewriting ? stopRewrite : undefined}
              onClose={() => {
                setRevising(false)
                setReviseSelection(null)
              }}
              onOpenThread={onAsk ? () => void ask() : undefined}
            />
          )}
        </>
      )}
      {current.gmailDrafts?.map((copy) => (
        <div key={copy.id} className="sky-writing-draft-actions sky-writing-receipt" role="status">
          <a href={copy.url} target="_blank" rel="noopener noreferrer">
            Draft for {addressLabel(copy.to)} · Open in Gmail ↗
          </a>
        </div>
      ))}
      {current.slackDrafts?.map((copy) => (
        <div key={copy.id} className="sky-writing-draft-actions sky-writing-receipt" role="status">
          <a href={copy.url} target="_blank" rel="noopener noreferrer">
            Draft for {copy.label} · Open in Slack ↗
          </a>
        </div>
      ))}
      {current.beeperDrafts?.map((copy) => (
        <div key={copy.accountID + copy.id} className="sky-writing-draft-actions sky-writing-receipt" role="status">
          <BeeperReceipt chat={copy.id}>{`Draft for ${copy.label} · Open in Beeper`}</BeeperReceipt>
        </div>
      ))}
      {current.deliveries
        ?.filter((delivery) => delivery !== latestConfirmed)
        .map((delivery) => (
          <div
            key={(delivery.workspace ?? delivery.provider) + delivery.sender + delivery.target}
            className="sky-writing-draft-actions sky-writing-receipt"
            role="status"
          >
            {delivery.provider === 'beeper' ? (
              <BeeperReceipt chat={delivery.target}>
                {delivery.beeperMessageID
                  ? `Sent to ${delivery.label} · Open in Beeper`
                  : `Delivery to ${delivery.label} is unconfirmed · Check Beeper`}
              </BeeperReceipt>
            ) : delivery.url ? (
              <a href={delivery.url} target="_blank" rel="noopener noreferrer">
                Sent to {delivery.label} · Open in {delivery.provider === 'gmail' ? 'Gmail' : 'Slack'} ↗
              </a>
            ) : (
              <span>
                Delivery to {delivery.label} is unconfirmed. Check {delivery.provider === 'gmail' ? 'Gmail' : 'Slack'}{' '}
                before sending again.
              </span>
            )}
          </div>
        ))}
      {error && (
        <p className="sky-writing-draft-error" role="alert">
          {error}
        </p>
      )}
      {learningError && (
        <div className="sky-writing-draft-error" role="status">
          <p>Your draft is saved. Learning could not finish: {learningError}</p>
          <Button size="sm" disabled={isBusy} onClick={() => void act({ action: 'retry-learning' })}>
            Retry learning
          </Button>
        </div>
      )}
      {!unsaved && (
        <WritingVoiceQuestions
          source={`draft:${draft.id}`}
          refreshKey={JSON.stringify(
            draft.versions.map((v) => [
              v.version,
              v.accepted,
              Boolean(v.question),
              v.answer,
              Boolean(v.lesson),
              Boolean(v.learningDone),
            ]),
          )}
          polling={learning}
        />
      )}
    </section>
  )
}
