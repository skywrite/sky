import { Button } from '@mantine/core'
import { useState } from 'react'
import type { VoiceCompactPreview, VoiceEditRecord } from '#lib/writingVoice/types.ts'
import { inPlace } from '../shell/inPlace.ts'
import { writingStyleHref } from './routes.ts'
import { writingVoiceRequest } from './voiceApi.ts'
import { VoiceEditCard, type DismissedEditKind } from './VoiceEditCard.tsx'
import type { VoiceStatus } from './writingVoice.tsx'

function SparkIcon() {
  return (
    <svg
      width="15"
      height="15"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M12 3c.4 4.5 2.5 6.6 7 7-4.5.4-6.6 2.5-7 7-.4-4.5-2.5-6.6-7-7 4.5-.4 6.6-2.5 7-7Z" />
    </svg>
  )
}

export function LearningTab({
  status,
  dismissed,
  navigate,
  onEditChange,
  onEditDismiss,
  onEditRestore,
  onRulesMerged,
}: {
  status: VoiceStatus | null
  dismissed: Record<string, { edit: VoiceEditRecord; kind: DismissedEditKind }>
  navigate?: (path: string, replace?: boolean) => void
  onEditChange: (next: VoiceEditRecord) => void
  onEditDismiss: (next: VoiceEditRecord, kind: DismissedEditKind) => void
  onEditRestore: (restored: VoiceEditRecord) => void
  onRulesMerged: () => Promise<void>
}) {
  const [preview, setPreview] = useState<VoiceCompactPreview | null>(null)
  const [previewing, setPreviewing] = useState(false)
  const [merging, setMerging] = useState(false)
  const [error, setError] = useState('')
  const [note, setNote] = useState('')

  const edits = status?.edits ?? []
  const activeIds = new Set(edits.map((edit) => edit.id))
  const dismissedList = Object.values(dismissed).filter((entry) => !activeIds.has(entry.edit.id))

  const pendingQuestions = edits.filter((edit) => !edit.lesson)
  const learnedLessons = edits.filter((edit) => Boolean(edit.lesson))
  const skippedDismissed = dismissedList.filter((entry) => entry.kind === 'skipped')
  const forgottenDismissed = dismissedList.filter((entry) => entry.kind === 'forgotten')

  const hasQuestions = pendingQuestions.length > 0 || skippedDismissed.length > 0
  const hasLearnings = learnedLessons.length > 0 || forgottenDismissed.length > 0
  const tryHref = writingStyleHref('try')

  const go = (href: string) => (event: React.MouseEvent<HTMLAnchorElement>) => {
    if (navigate) inPlace(event, () => navigate(href))
  }

  const openPreview = async () => {
    if (preview) {
      setPreview(null)
      return
    }
    if (previewing || merging) return
    setPreviewing(true)
    setError('')
    setNote('')
    try {
      const next = await writingVoiceRequest<VoiceCompactPreview>('/compact/preview', 'POST', {})
      setPreview(next)
    } catch (problem) {
      setError(problem instanceof Error ? problem.message : 'Sky could not prepare a preview right now.')
    } finally {
      setPreviewing(false)
    }
  }

  const applyMerge = async () => {
    if (!preview || merging) return
    setMerging(true)
    setError('')
    setNote('')
    try {
      const result = await writingVoiceRequest<{ compacted: number }>('/compact', 'POST', preview)
      setPreview(null)
      await onRulesMerged()
      setNote(`${result.compacted} ${result.compacted === 1 ? 'lesson' : 'lessons'} merged into your Style Guide.`)
    } catch (problem) {
      setPreview(null)
      setError(problem instanceof Error ? problem.message : 'Sky could not merge these lessons right now.')
    } finally {
      setMerging(false)
    }
  }

  const handleEditChange = (next: VoiceEditRecord) => {
    setPreview(null)
    onEditChange(next)
  }

  const handleEditDismiss = (next: VoiceEditRecord, kind: DismissedEditKind) => {
    setPreview(null)
    onEditDismiss(next, kind)
  }

  const handleEditRestore = (restored: VoiceEditRecord) => {
    setPreview(null)
    onEditRestore(restored)
  }

  if (!status) {
    return (
      <p className="sky-set-note" role="status">
        Loading recent learnings…
      </p>
    )
  }

  return (
    <div className="sky-writing-stack">
      {error && (
        <p role="alert" className="sky-writing-error">
          {error}
        </p>
      )}
      {note && (
        <p role="status" className="sky-writing-notice">
          {note}
        </p>
      )}
      {status.compactionError && (
        <p role="alert" className="sky-writing-error">
          Merging lessons into your Style Guide paused: {status.compactionError} Your drafts still keep them.
        </p>
      )}

      {!hasQuestions && !hasLearnings ? (
        <section className="sky-writing-empty">
          <h2>All caught up</h2>
          <p>
            Whenever you edit a Ghostwriter draft, Sky asks one quick question here so future drafts match your voice.
          </p>
          <a href={tryHref} onClick={go(tryHref)} className="sky-writing-empty-link">
            Try drafting a sample →
          </a>
        </section>
      ) : (
        <>
          {hasQuestions && (
            <section className="sky-writing-section" aria-label="Questions from recent edits">
              <div className="sky-writing-section-head">
                <div>
                  <h2 className="sky-writing-section-title">
                    {pendingQuestions.length === 1 ? 'Question from a recent edit' : 'Questions from recent edits'}
                  </h2>
                </div>
              </div>
              <div className="sky-writing-queue">
                {pendingQuestions.map((edit) => (
                  <VoiceEditCard
                    key={edit.id}
                    edit={edit}
                    showFullContext
                    onChange={handleEditChange}
                    onDismiss={handleEditDismiss}
                  />
                ))}
                {skippedDismissed.map(({ edit, kind }) => (
                  <VoiceEditCard
                    key={edit.id}
                    edit={edit}
                    dismissedKind={kind}
                    onChange={() => {}}
                    onRestore={handleEditRestore}
                  />
                ))}
              </div>
            </section>
          )}

          {hasLearnings && (
            <section className="sky-writing-section" aria-label="Recent learnings">
              <div className="sky-writing-section-head">
                <div>
                  <h2 className="sky-writing-section-title">Recent learnings ({learnedLessons.length})</h2>
                  <p className="sky-writing-section-sub">
                    Active right now. Ghostwriter merges these into your Style Guide automatically, or you can merge
                    them anytime.
                  </p>
                </div>
                {learnedLessons.length > 0 && (
                  <Button
                    size="compact-sm"
                    loading={previewing}
                    disabled={merging || status.compacting}
                    onClick={() => void openPreview()}
                  >
                    {preview ? 'Close preview' : status.compacting ? 'Merging…' : 'Merge into Style Guide'}
                  </Button>
                )}
              </div>

              {preview && (
                <div className="sky-writing-merge-preview" role="region" aria-label="Style Guide merge preview">
                  <div className="sky-writing-merge-head">
                    <SparkIcon />
                    <span>Additions to your Style Guide</span>
                  </div>
                  {preview.lessons.length > 0 ? (
                    <div className="sky-writing-merge-adds">
                      {preview.lessons.map((lesson, index) => (
                        <div key={index} className="sky-writing-merge-add">
                          <span className="sky-writing-merge-plus" aria-hidden="true">
                            +
                          </span>
                          <span>
                            <strong>{lesson.scope}:</strong> {lesson.text}
                          </span>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <p className="sky-writing-merge-note">
                      Your Style Guide already covers these edits — merging will mark them as folded.
                    </p>
                  )}
                  {preview.covered.length > 0 && (
                    <div className="sky-writing-merge-covered">
                      Already covered in your Style Guide:{' '}
                      {preview.covered.map((item) => `“${item.quote}”`).join(' · ')}
                    </div>
                  )}
                  <div className="sky-writing-inline-actions">
                    <Button size="compact-sm" disabled={merging} onClick={() => setPreview(null)}>
                      Cancel
                    </Button>
                    <Button
                      size="compact-sm"
                      variant="primary"
                      loading={merging}
                      disabled={merging}
                      onClick={() => void applyMerge()}
                    >
                      {preview.lessons.length > 0 ? 'Add to Style Guide' : 'Mark as merged'}
                    </Button>
                  </div>
                </div>
              )}

              <div className="sky-writing-queue">
                {forgottenDismissed.map(({ edit, kind }) => (
                  <VoiceEditCard
                    key={edit.id}
                    edit={edit}
                    dismissedKind={kind}
                    onChange={() => {}}
                    onRestore={handleEditRestore}
                  />
                ))}
                {learnedLessons.map((edit) => (
                  <VoiceEditCard
                    key={edit.id}
                    edit={edit}
                    showFullContext
                    onChange={handleEditChange}
                    onDismiss={handleEditDismiss}
                  />
                ))}
              </div>
            </section>
          )}
        </>
      )}
    </div>
  )
}
