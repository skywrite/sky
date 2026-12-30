import { Button, Textarea, TextInput } from '@mantine/core'
import { useId, useState } from 'react'
import type { VoiceEditRecord } from '#lib/writingVoice/types.ts'
import { writingVoiceRequest } from './voiceApi.ts'

export type DismissedEditKind = 'skipped' | 'forgotten'

const icons = {
  spark: 'M12 3c.4 4.5 2.5 6.6 7 7-4.5.4-6.6 2.5-7 7-.4-4.5-2.5-6.6-7-7 4.5-.4 6.6-2.5 7-7Z',
  check: 'm5 12 4 4L19 6',
  edit: 'm15 5 4 4 M4 20l4.5-1L21 6.5a1.5 1.5 0 0 0 0-2L19.5 3a1.5 1.5 0 0 0-2 0L5 15.5Z',
  arrow: 'M5 12h14m-6-6 6 6-6 6',
}

function VoiceIcon({ name, size = 15 }: { name: keyof typeof icons; size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={name === 'check' ? '2.1' : '1.75'}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d={icons[name]} />
    </svg>
  )
}

/** One edit of a draft and what Ghostwriter learned (or skipped) from it. */
export function VoiceEditCard({
  edit: example,
  onChange,
  onDismiss,
  onRestore,
  dismissedKind,
  collapsible = false,
  showFullContext = false,
}: {
  edit: VoiceEditRecord
  onChange: (edit: VoiceEditRecord) => void
  onDismiss?: (edit: VoiceEditRecord, kind: DismissedEditKind) => void
  onRestore?: (edit: VoiceEditRecord) => void
  dismissedKind?: DismissedEditKind
  collapsible?: boolean
  showFullContext?: boolean
}) {
  const [own, setOwn] = useState(false)
  const [text, setText] = useState('')
  const [collapsed, setCollapsed] = useState(false)
  const [editingLesson, setEditingLesson] = useState(false)
  const [lessonText, setLessonText] = useState('')
  const [lessonScope, setLessonScope] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const ownAnswerId = useId()

  const run = async <T,>(work: () => Promise<T>, fallback: string): Promise<T | undefined> => {
    if (busy) return undefined
    setBusy(true)
    setError('')
    try {
      return await work()
    } catch (problem) {
      setError(problem instanceof Error ? problem.message : fallback)
      return undefined
    } finally {
      setBusy(false)
    }
  }

  const act = async (action: string, payload?: { option?: number; text?: string }) => {
    const result = await run(
      () =>
        writingVoiceRequest<{ edit: VoiceEditRecord }>(`/edits/${encodeURIComponent(example.id)}/${action}`, 'POST', {
          revision: example.revision,
          ...payload,
        }),
      'Sky could not save your answer.',
    )
    if (!result) return
    onChange(result.edit)
    setOwn(false)
    setText('')
  }

  const dismiss = async (kind: DismissedEditKind) => {
    const result = await run(
      () =>
        writingVoiceRequest<{ edit: VoiceEditRecord }>(`/edits/${encodeURIComponent(example.id)}/dismiss`, 'POST', {
          revision: example.revision,
        }),
      kind === 'forgotten' ? 'Sky could not forget this lesson.' : 'Sky could not skip this edit.',
    )
    if (!result) return
    setOwn(false)
    setEditingLesson(false)
    setCollapsed(false)
    if (onDismiss) onDismiss(result.edit, kind)
    else onChange(result.edit)
  }

  const restore = async () => {
    const result = await run(
      () =>
        writingVoiceRequest<{ edit: VoiceEditRecord }>(`/edits/${encodeURIComponent(example.id)}/restore`, 'POST', {
          revision: example.revision,
        }),
      'Sky could not restore this edit.',
    )
    if (!result) return
    setCollapsed(false)
    if (onRestore) onRestore(result.edit)
    else onChange(result.edit)
  }

  const startEditLesson = () => {
    if (!example.lesson) return
    setLessonText(example.lesson.text)
    setLessonScope(example.lesson.scope)
    setEditingLesson(true)
    setError('')
  }

  const saveLesson = async () => {
    const nextText = lessonText.trim()
    const nextScope = lessonScope.trim()
    if (!nextText || !nextScope) return
    const result = await run(
      () =>
        writingVoiceRequest<{ edit: VoiceEditRecord }>(`/edits/${encodeURIComponent(example.id)}/lesson`, 'PUT', {
          revision: example.revision,
          text: nextText,
          scope: nextScope,
        }),
      'Sky could not update this lesson.',
    )
    if (!result) return
    setEditingLesson(false)
    onChange(result.edit)
  }

  const fullContext = showFullContext && (
    <details className="sky-writing-pair">
      <summary>Draft, Revision, and Your Answer</summary>
      <div className="sky-writing-pair-grid">
        <div>
          <span>Original draft</span>
          <p>{example.original}</p>
        </div>
        <div>
          <span>Your revision</span>
          <p>{example.revised}</p>
        </div>
      </div>
      {example.answer && <p className="sky-writing-pair-answer">Your answer: {example.answer}</p>}
    </details>
  )

  if (example.dismissed) {
    const forgotten = dismissedKind === 'forgotten' || (dismissedKind === undefined && Boolean(example.lesson))
    return (
      <section className="sky-writing-example sky-writing-strip sky-writing-strip-muted" aria-label="Voice learning">
        <span role="status">
          {forgotten
            ? 'Lesson forgotten · Your writing rules won’t include this edit.'
            : 'Marked as a one-off change · Ghostwriter won’t turn this into a style rule.'}
        </span>
        <div className="sky-writing-strip-actions">
          <Button size="compact-sm" variant="primary-quiet" disabled={busy} onClick={() => void restore()}>
            Undo
          </Button>
        </div>
        {error && (
          <p role="alert" className="sky-writing-error sky-writing-strip-error">
            {error}
          </p>
        )}
      </section>
    )
  }

  if (example.lesson) {
    if (editingLesson) {
      const canSave = Boolean(!busy && lessonText.trim() && lessonScope.trim())
      return (
        <section
          className="sky-writing-example sky-writing-learned"
          aria-label="Edit learned lesson"
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing) return
            if ((event.metaKey || event.ctrlKey) && event.key === 'Enter' && canSave) {
              event.preventDefault()
              void saveLesson()
            } else if (event.key === 'Escape' && !busy) {
              event.preventDefault()
              setEditingLesson(false)
              setError('')
            }
          }}
        >
          <div className="sky-writing-learned-top">
            <span className="sky-writing-learned-badge">
              <VoiceIcon name="edit" />
              Edit lesson
            </span>
          </div>
          <div className="sky-writing-edit-grid">
            <Textarea
              autoFocus
              label="What Ghostwriter should remember"
              value={lessonText}
              onChange={(event) => setLessonText(event.currentTarget.value)}
              autosize
              minRows={2}
              maxLength={1600}
              disabled={busy}
            />
            <TextInput
              label="Applies to"
              value={lessonScope}
              onChange={(event) => setLessonScope(event.currentTarget.value)}
              maxLength={300}
              disabled={busy}
            />
          </div>
          {error && (
            <p role="alert" className="sky-writing-error">
              {error}
            </p>
          )}
          <div className="sky-writing-inline-actions">
            <Button
              size="compact-sm"
              disabled={busy}
              onClick={() => {
                setEditingLesson(false)
                setError('')
              }}
            >
              Cancel
            </Button>
            <Button
              size="compact-sm"
              variant="primary"
              disabled={!canSave}
              loading={busy}
              onClick={() => void saveLesson()}
            >
              Save lesson
            </Button>
          </div>
        </section>
      )
    }

    return (
      <section className="sky-writing-example sky-writing-learned" aria-label="Learned lesson">
        <div className="sky-writing-learned-top">
          <span className="sky-writing-learned-badge">
            <VoiceIcon name="check" />
            Learned for Ghostwriter
          </span>
          <div className="sky-writing-learned-actions">
            <Button
              size="compact-sm"
              aria-label="Edit lesson"
              disabled={busy}
              leftSection={<VoiceIcon name="edit" size={14} />}
              onClick={startEditLesson}
            >
              Edit
            </Button>
            <Button size="compact-sm" variant="danger-quiet" disabled={busy} onClick={() => void dismiss('forgotten')}>
              Forget
            </Button>
          </div>
        </div>
        <p className="sky-writing-lesson" role="status">
          {example.lesson.text}
        </p>
        <div className="sky-writing-scope-row">
          <span>Applies to</span>
          <span className="sky-writing-scope-chip">{example.lesson.scope}</span>
        </div>
        {error && (
          <p role="alert" className="sky-writing-error">
            {error}
          </p>
        )}
        {fullContext}
      </section>
    )
  }

  if (example.question && !example.answer) {
    if (collapsible && collapsed) {
      return (
        <section className="sky-writing-example sky-writing-strip" aria-label="Voice learning prompt">
          <div className="sky-writing-strip-left">
            <span className="sky-writing-strip-icon">
              <VoiceIcon name="spark" />
            </span>
            <span className="sky-writing-strip-question" title={example.question.question}>
              {example.question.question}
            </span>
          </div>
          <div className="sky-writing-strip-actions">
            <Button size="compact-sm" disabled={busy} onClick={() => void dismiss('skipped')}>
              One-off / Skip
            </Button>
            <Button size="compact-sm" variant="primary-quiet" disabled={busy} onClick={() => setCollapsed(false)}>
              Answer
            </Button>
          </div>
          {error && (
            <p role="alert" className="sky-writing-error sky-writing-strip-error">
              {error}
            </p>
          )}
        </section>
      )
    }

    return (
      <section className="sky-writing-example sky-writing-panel" aria-label="Learn from your revision">
        <div className="sky-writing-panel-head">
          <span className="sky-writing-panel-kicker">
            <VoiceIcon name="spark" />
            Ghostwriter · {example.medium}
          </span>
          <div className="sky-writing-panel-controls">
            <Button size="compact-sm" disabled={busy} onClick={() => void dismiss('skipped')}>
              One-off / Skip
            </Button>
            {collapsible && (
              <Button
                size="compact-sm"
                className="sky-writing-hide-btn"
                disabled={busy}
                onClick={() => {
                  setCollapsed(true)
                  setOwn(false)
                }}
              >
                Hide
              </Button>
            )}
          </div>
        </div>
        <h3 className="sky-writing-question">{example.question.question}</h3>
        <div className="sky-writing-change">
          <div className="sky-writing-diff-row sky-writing-diff-before">
            <span className="sky-writing-diff-mark" aria-hidden="true">
              −
            </span>
            <p>{example.question.before || '(added text)'}</p>
          </div>
          <div className="sky-writing-diff-row sky-writing-diff-after">
            <span className="sky-writing-diff-mark" aria-hidden="true">
              +
            </span>
            <p>{example.question.after || '(removed text)'}</p>
          </div>
        </div>
        <div className="sky-writing-choices" role="group" aria-label="Reason for your revision">
          {example.question.options.map((option, index) => (
            <Button
              key={index}
              className="sky-writing-choice"
              disabled={busy}
              onClick={() => void act('answer', { option: index })}
            >
              <span className="sky-writing-choice-number" aria-hidden="true">
                {index + 1}
              </span>
              <span className="sky-writing-choice-text">{option}</span>
              <span className="sky-writing-choice-arrow" aria-hidden="true">
                <VoiceIcon name="arrow" size={16} />
              </span>
            </Button>
          ))}
        </div>
        {own ? (
          <div className="sky-writing-own" id={ownAnswerId}>
            <Textarea
              autoFocus
              label="What would you like Sky to learn?"
              placeholder="Tell Ghostwriter why you made this change…"
              value={text}
              onChange={(event) => setText(event.currentTarget.value)}
              autosize
              minRows={2}
              maxLength={4000}
              disabled={busy}
            />
            <div className="sky-writing-inline-actions">
              <Button size="compact-sm" disabled={busy} onClick={() => setOwn(false)}>
                Cancel
              </Button>
              <Button
                size="compact-sm"
                variant="primary"
                disabled={busy || !text.trim()}
                loading={busy}
                onClick={() => void act('answer', { text })}
              >
                Save answer
              </Button>
            </div>
          </div>
        ) : (
          <div className="sky-writing-panel-foot">
            <Button
              size="compact-sm"
              className="sky-writing-own-toggle"
              variant="primary-quiet"
              disabled={busy}
              aria-expanded={false}
              aria-controls={ownAnswerId}
              onClick={() => setOwn(true)}
              leftSection={<span aria-hidden="true">+</span>}
            >
              Write my own
            </Button>
          </div>
        )}
        {(error || example.error) && (
          <p role="alert" className="sky-writing-error">
            {error || example.error}
          </p>
        )}
        {busy && (
          <p className="sky-writing-status" role="status">
            Saving your answer and learning from it…
          </p>
        )}
        {fullContext}
      </section>
    )
  }

  // Preparing question or extracting lesson from a saved answer (or error state).
  const statusText = example.answer
    ? example.error
      ? 'Your answer is saved. Sky could not finish the lesson.'
      : 'Saving your answer and updating Ghostwriter’s lesson…'
    : example.error
      ? 'Your edit is saved. Sky could not prepare the question.'
      : 'Preparing a quick question about your revision…'

  return (
    <section className="sky-writing-example sky-writing-strip" aria-label="Learn from your revision">
      <div className="sky-writing-strip-left">
        <span className="sky-writing-strip-icon">
          <VoiceIcon name="spark" />
        </span>
        <span role="status">{statusText}</span>
      </div>
      <div className="sky-writing-strip-actions">
        {example.error && (
          <Button size="compact-sm" variant="primary-quiet" disabled={busy} onClick={() => void act('prepare')}>
            Retry learning
          </Button>
        )}
        <Button size="compact-sm" disabled={busy} onClick={() => void dismiss('skipped')}>
          One-off / Skip
        </Button>
      </div>
      {(error || example.error) && (
        <p role="alert" className="sky-writing-error sky-writing-strip-error">
          {error || example.error}
        </p>
      )}
      {fullContext}
    </section>
  )
}
