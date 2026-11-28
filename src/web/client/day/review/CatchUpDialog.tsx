import './CatchUpDialog.css'
import { Button, Checkbox, Drawer, Modal, TextInput } from '@mantine/core'
import { useMediaQuery } from '@mantine/hooks'
import { type DragEvent, useCallback, useEffect, useRef, useState } from 'react'
import type {
  CatchUpCloseStage,
  CatchUpMeeting,
  CatchUpTrackerRow,
  CatchUpView,
} from '../../../../service/handler/day/review/types.ts'
import type { MeetingImport } from '../../import/import.tsx'
import { useDialogTitle } from '../../lib/useDialogTitle.ts'
import { reviewRequest } from './dayReview.tsx'

const STAGE_LABEL: Record<CatchUpCloseStage, string> = {
  waiting: 'Waiting',
  recaps: 'Running recaps…',
  summarizing: 'Writing summary…',
  done: 'Closed',
  error: 'Failed',
  stopped: 'Stopped',
}

function debriefPrompt(meeting: CatchUpMeeting): string {
  return [
    `Help me quickly debrief this unfiled meeting from ${meeting.ymd} and file a meeting note for it: ${meeting.title}.`,
    meeting.detail ? `Calendar details: ${meeting.detail}.` : '',
    'Ask me 2–3 short questions (key decisions, takeaways, and follow-ups) so I can answer in a few sentences or voice-dump it, then file the meeting notes on that day.',
  ]
    .filter(Boolean)
    .join('\n\n')
}

function TrackerDayCell({
  tracker,
  ymd,
  dayLabel,
  answered,
  initial,
  busy,
  onSave,
}: {
  tracker: CatchUpTrackerRow
  ymd: string
  dayLabel: string
  answered: boolean
  initial: Record<string, string>
  busy: boolean
  onSave: (values: Record<string, string>) => void
}) {
  const [values, setValues] = useState<Record<string, string>>(initial)
  const initialKey = JSON.stringify(initial)
  useEffect(() => {
    setValues(JSON.parse(initialKey) as Record<string, string>)
  }, [initialKey])

  const hasValue = tracker.columns.some((col) => (values[col.name] ?? '').trim() !== '')

  return (
    <form
      className="sky-catchup-tracker-cell"
      data-answered={answered || undefined}
      onSubmit={(event) => {
        event.preventDefault()
        if (hasValue) onSave(values)
      }}
    >
      <div className="sky-catchup-tracker-cell-head">
        <span>{dayLabel}</span>
        {answered && <span className="sky-catchup-saved">✓ Saved</span>}
      </div>
      <div className="sky-catchup-tracker-inputs">
        {tracker.columns.map((col) => (
          <TextInput
            key={col.name}
            size="xs"
            aria-label={`${tracker.title} ${col.name} on ${ymd}`}
            placeholder={col.unit ? `${col.name} (${col.unit})` : col.name}
            value={values[col.name] ?? ''}
            disabled={busy}
            onChange={(event) => setValues((prev) => ({ ...prev, [col.name]: event.currentTarget.value }))}
          />
        ))}
        <Button type="submit" size="compact-xs" variant="secondary" disabled={busy || !hasValue}>
          Save
        </Button>
      </div>
    </form>
  )
}

export function CatchUpDialog({
  onClose,
  onChanged,
  navigate,
  onImportMeeting,
  onImportFiles,
  onDebriefMeeting,
}: {
  onClose: () => void
  onChanged: () => void
  navigate: (href: string) => void
  onImportMeeting: (files: File[], meeting: MeetingImport) => void
  onImportFiles: (files: File[]) => void
  onDebriefMeeting?: (message: string) => Promise<void>
}) {
  const phone = useMediaQuery('(max-width: 900px)') ?? false
  const [view, setView] = useState<CatchUpView | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [runRecaps, setRunRecaps] = useState(true)
  const [dragOver, setDragOver] = useState(false)
  const singleFileInput = useRef<HTMLInputElement>(null)
  const bulkFileInput = useRef<HTMLInputElement>(null)
  const activeMeeting = useRef<MeetingImport | undefined>(undefined)
  const wasClosing = useRef(false)

  useDialogTitle('sky · Catch up')

  const load = useCallback(async () => {
    try {
      const fresh = await reviewRequest<CatchUpView>('catch-up')
      setView(fresh)
      setError(null)
      if (wasClosing.current && !fresh.closing?.running) {
        onChanged()
      }
      wasClosing.current = Boolean(fresh.closing?.running)
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    }
  }, [onChanged])

  useEffect(() => {
    void load()
  }, [load])

  useEffect(() => {
    if (!view?.closing?.running) return
    const timer = window.setInterval(() => {
      void load()
    }, 2000)
    return () => clearInterval(timer)
  }, [view?.closing?.running, load])

  const act = async (key: string, fn: () => Promise<CatchUpView>) => {
    setBusy(key)
    setError(null)
    try {
      const fresh = await fn()
      setView(fresh)
      wasClosing.current = Boolean(fresh.closing?.running)
      onChanged()
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(null)
    }
  }

  const handleBulkFiles = (files: File[]) => {
    if (!files.length) return
    onClose()
    onImportFiles(files)
  }

  const onDrop = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault()
    setDragOver(false)
    const files = Array.from(event.dataTransfer.files)
    handleBulkFiles(files)
  }

  const closingRunning = Boolean(view?.closing?.running)

  const content = (
    <div className="sky-catchup">
      <input
        ref={singleFileInput}
        type="file"
        hidden
        accept=".txt,.md,.vtt,.srt,.m4a,.mp3,.wav,.mp4"
        onChange={(event) => {
          const files = Array.from(event.currentTarget.files ?? [])
          event.currentTarget.value = ''
          const meeting = activeMeeting.current
          if (files.length && meeting) {
            onClose()
            onImportMeeting(files, meeting)
          }
        }}
      />
      <input
        ref={bulkFileInput}
        type="file"
        hidden
        multiple
        accept=".txt,.md,.vtt,.srt,.m4a,.mp3,.wav,.mp4"
        onChange={(event) => {
          const files = Array.from(event.currentTarget.files ?? [])
          event.currentTarget.value = ''
          handleBulkFiles(files)
        }}
      />

      <div className="sky-catchup-body">
        {error && (
          <div className="sky-review-error" role="alert">
            {error}
            <Button size="compact-sm" disabled={Boolean(busy)} onClick={() => void load()}>
              Refresh
            </Button>
          </div>
        )}

        {!view ? (
          <p role="status">Loading catch-up…</p>
        ) : !view.enabled ? (
          <div className="sky-review-empty">
            <div>
              <h3>Multi-day Catch-Up is turned off</h3>
              <p>Turn it on under Settings → Notebook → Day review &amp; catch-up.</p>
              <Button
                variant="secondary"
                size="sm"
                onClick={() => {
                  onClose()
                  navigate('/settings/notebook/day-review')
                }}
              >
                Open Settings
              </Button>
            </div>
          </div>
        ) : view.days.length === 0 && !view.closing ? (
          <div className="sky-review-empty" role="status">
            <span aria-hidden="true">✓</span>
            <div>
              <h3>All caught up</h3>
              <p>There are no open past days left in the last {view.windowDays} days.</p>
            </div>
          </div>
        ) : (
          <>
            {view.days.length > 0 && (
              <section className="sky-catchup-section" aria-label="Open days">
                <div className="sky-catchup-days">
                  {view.days.map((d) => (
                    <button
                      key={d.ymd}
                      type="button"
                      className="sky-catchup-day-pill"
                      onClick={() => {
                        onClose()
                        navigate(`/${d.ymd}`)
                      }}
                    >
                      <strong>{d.label}</strong>
                      <span>
                        {d.recapsReady}/{d.recapsTotal} recaps
                      </span>
                    </button>
                  ))}
                </div>
              </section>
            )}

            {view.streaks.length > 0 && (
              <section className="sky-catchup-section" aria-labelledby="sky-catchup-streaks">
                <h3 id="sky-catchup-streaks">Streaks</h3>
                <div className="sky-catchup-table-wrap">
                  <table className="sky-catchup-table">
                    <thead>
                      <tr>
                        <th>Habit</th>
                        {view.days.map((d) => (
                          <th key={d.ymd}>{d.label}</th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {view.streaks.map((row) => (
                        <tr key={row.name}>
                          <td className="sky-catchup-streak-name">
                            <strong>{row.title}</strong>
                          </td>
                          {row.cells.map((cell) => {
                            const cellKey = `streak:${row.name}:${cell.ymd}`
                            return (
                              <td key={cell.ymd} className="sky-catchup-check-cell">
                                {cell.tracked ? (
                                  <Checkbox
                                    aria-label={`${row.title} on ${cell.ymd}`}
                                    checked={cell.done}
                                    disabled={Boolean(busy) || closingRunning || Boolean(cell.blocked)}
                                    onChange={() =>
                                      void act(cellKey, () =>
                                        reviewRequest<CatchUpView>('catch-up/streak', {
                                          name: row.name,
                                          date: cell.ymd,
                                          done: !cell.done,
                                          expectedDone: cell.done,
                                        }),
                                      )
                                    }
                                  />
                                ) : (
                                  <span className="sky-catchup-na" aria-hidden="true">
                                    —
                                  </span>
                                )}
                              </td>
                            )
                          })}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </section>
            )}

            {view.trackers.length > 0 && (
              <section className="sky-catchup-section" aria-labelledby="sky-catchup-tracking">
                <h3 id="sky-catchup-tracking">Tracking</h3>
                <div className="sky-catchup-trackers">
                  {view.trackers.map((tracker) => (
                    <div key={tracker.name} className="sky-catchup-tracker-row">
                      <div className="sky-catchup-tracker-head">
                        <strong>{tracker.title}</strong>
                        {tracker.question && <span>{tracker.question}</span>}
                      </div>
                      <div className="sky-catchup-tracker-grid">
                        {tracker.cells
                          .filter((c) => c.scheduled)
                          .map((cell) => {
                            const dayMeta = view.days.find((d) => d.ymd === cell.ymd)
                            const key = `tracking:${tracker.name}:${cell.ymd}`
                            return (
                              <TrackerDayCell
                                key={cell.ymd}
                                tracker={tracker}
                                ymd={cell.ymd}
                                dayLabel={dayMeta?.label ?? cell.ymd}
                                answered={cell.answered}
                                initial={cell.values}
                                busy={Boolean(busy) || closingRunning}
                                onSave={(values) =>
                                  void act(key, () =>
                                    reviewRequest<CatchUpView>('catch-up/tracking', {
                                      name: tracker.name,
                                      date: cell.ymd,
                                      values,
                                      revision: tracker.revision,
                                    }),
                                  )
                                }
                              />
                            )
                          })}
                      </div>
                    </div>
                  ))}
                </div>
              </section>
            )}

            {view.days.length === 0 && view.closing && !view.closing.running && (
              <div className="sky-review-empty" role="status">
                <span aria-hidden="true">✓</span>
                <div>
                  <h3>All caught up</h3>
                  <p>Every open day in this batch has been processed.</p>
                </div>
              </div>
            )}

            {view.days.length > 0 && (
              <section className="sky-catchup-section" aria-labelledby="sky-catchup-meetings">
                <div className="sky-catchup-section-head">
                  <h3 id="sky-catchup-meetings">
                    Unfiled meetings{view.meetings.length > 0 ? ` (${view.meetings.length})` : ''}
                  </h3>
                  <Button
                    size="compact-sm"
                    variant="secondary"
                    disabled={Boolean(busy) || closingRunning}
                    onClick={() => bulkFileInput.current?.click()}
                  >
                    Upload transcripts
                  </Button>
                </div>
                <div
                  className="sky-catchup-dropzone"
                  data-over={dragOver || undefined}
                  onDragOver={(e) => {
                    e.preventDefault()
                    setDragOver(true)
                  }}
                  onDragLeave={() => setDragOver(false)}
                  onDrop={onDrop}
                >
                  Drop one or more <code>.vtt</code>, <code>.txt</code>, or audio files here to file them in bulk.
                </div>
                {view.expiredMeetingsCount > 0 && view.meetingExpireDays > 0 && (
                  <p className="sky-catchup-hint">
                    {view.expiredMeetingsCount} unfiled {view.expiredMeetingsCount === 1 ? 'meeting' : 'meetings'} older
                    than {view.meetingExpireDays} {view.meetingExpireDays === 1 ? 'day' : 'days'} cleared automatically.
                  </p>
                )}
                {view.meetings.length === 0 ? (
                  <p className="sky-catchup-hint">No unfiled meetings waiting across these days.</p>
                ) : (
                  <div className="sky-catchup-meetings">
                    {view.meetings.map((item) => (
                      <div key={`${item.ymd}:${item.id}`} className="sky-review-item">
                        <div className="sky-review-row">
                          <div className="sky-review-copy">
                            <span className="sky-catchup-meeting-day">{item.dayLabel}</span>{' '}
                            <strong>{item.title}</strong>
                            {item.detail && <p>{item.detail}</p>}
                          </div>
                          <div className="sky-review-actions">
                            {item.meeting && (
                              <Button
                                size="xs"
                                variant="primary"
                                disabled={Boolean(busy) || closingRunning}
                                onClick={() => {
                                  activeMeeting.current = item.meeting
                                  singleFileInput.current?.click()
                                }}
                              >
                                Import notes
                              </Button>
                            )}
                            {onDebriefMeeting && (
                              <Button
                                size="xs"
                                variant="secondary"
                                disabled={Boolean(busy) || closingRunning}
                                onClick={() => {
                                  onClose()
                                  void onDebriefMeeting(debriefPrompt(item))
                                }}
                              >
                                Debrief in chat
                              </Button>
                            )}
                            <Button
                              size="xs"
                              disabled={Boolean(busy) || closingRunning}
                              onClick={() =>
                                void act(`skip:${item.ymd}:${item.id}`, () =>
                                  reviewRequest<CatchUpView>('catch-up/meeting/skip', { ymd: item.ymd, id: item.id }),
                                )
                              }
                            >
                              Skip
                            </Button>
                          </div>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </section>
            )}

            {view.closing && (
              <section className="sky-catchup-section sky-review-summary" aria-label="Closing progress">
                <div className="sky-catchup-section-head">
                  <h3>{view.closing.running ? 'Closing open days…' : 'Catch-up summary'}</h3>
                  {view.closing.running && (
                    <Button
                      size="compact-sm"
                      variant="secondary"
                      loading={busy === 'stop'}
                      onClick={() => void act('stop', () => reviewRequest<CatchUpView>('catch-up/close-all/stop', {}))}
                    >
                      Stop
                    </Button>
                  )}
                </div>
                {view.closing.days.map((item) => (
                  <div key={item.ymd} className="sky-review-job">
                    <span aria-hidden="true">{item.status === 'done' ? '✓' : item.status === 'error' ? '!' : '·'}</span>
                    <div>
                      <strong>{item.label}</strong>
                      <span className="sky-review-detail">{item.message ?? STAGE_LABEL[item.status]}</span>
                    </div>
                  </div>
                ))}
              </section>
            )}
          </>
        )}
      </div>

      <footer className="sky-review-footer">
        <div className="sky-review-footer-actions">
          <div className="sky-catchup-footer-left">
            {view?.enabled && view.days.length > 0 && (
              <Checkbox
                label="Run missing recaps first"
                size="sm"
                checked={runRecaps}
                disabled={closingRunning || Boolean(busy)}
                onChange={(event) => setRunRecaps(event.currentTarget.checked)}
              />
            )}
          </div>
          <div className="sky-review-navigation">
            <Button variant="secondary" disabled={Boolean(busy)} onClick={onClose}>
              {view?.days.length === 0 ? 'Done' : 'Close for now'}
            </Button>
            {view?.enabled && view.days.length > 0 && (
              <Button
                variant="primary"
                loading={busy === 'close-all' || closingRunning}
                disabled={Boolean(busy) || closingRunning}
                onClick={() =>
                  void act('close-all', () =>
                    reviewRequest<CatchUpView>('catch-up/close-all', {
                      days: view.days.map((d) => d.ymd),
                      runMissingRecaps: runRecaps,
                    }),
                  )
                }
              >
                Close all ({view.days.length} {view.days.length === 1 ? 'day' : 'days'})
              </Button>
            )}
          </div>
        </div>
      </footer>
    </div>
  )

  const dialogProps = {
    opened: true,
    onClose,
    title: view?.days.length ? `Catch up · ${view.days.length} open days` : 'Catch up',
    classNames: { content: 'sky-review-dialog-content', body: 'sky-review-dialog-body' },
    closeButtonProps: { 'aria-label': 'Close catch-up', disabled: Boolean(busy) },
  }

  return phone ? (
    <Drawer {...dialogProps} position="bottom" size="100%">
      {content}
    </Drawer>
  ) : (
    <Modal {...dialogProps} size={860} centered>
      {content}
    </Modal>
  )
}
