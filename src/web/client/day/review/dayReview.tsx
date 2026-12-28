import './dayReview.css'
import { Button, Drawer, Loader, Modal, TextInput } from '@mantine/core'
import { useMediaQuery } from '@mantine/hooks'
import { useEffect, useRef, useState } from 'react'
import {
  isReminder,
  REVIEW_STEPS,
  reviewItemStep,
  type ReviewItem,
  type ReviewJob,
  type ReviewPromptStatus,
  type ReviewStart,
  type ReviewStep,
  type ReviewView,
} from '../../../../service/handler/day/review/types.ts'
import type { MeetingImport } from '../../import/import.tsx'
import { useDialogTitle } from '../../lib/useDialogTitle.ts'
import { SunIcon } from '../dayStart.tsx'
import { MostImportantReviewItem } from './MostImportantReviewItem.tsx'
import { reviewHeadingDate, reviewShortDate, reviewWeekdayDate } from './reviewDate.ts'
import { ReviewIcon } from './ReviewIcon.tsx'
import { ReviewSteps, steps } from './reviewSteps.tsx'

const api = '/day-review/_api'
export async function reviewRequest<T>(route: string, body?: unknown): Promise<T> {
  const response = await fetch(
    `${api}/${route}`,
    body === undefined
      ? { cache: 'no-store' }
      : {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
          keepalive: true,
        },
  ).catch(() => {
    throw new Error('Sky did not answer. Refresh the review to check what saved, then try again.')
  })
  const value = (await response.json()) as T & { message?: string }
  if (!response.ok) throw new Error(value.message ?? 'The review could not be saved. Try again.')
  return value
}

/** Every tab shows the return prompt until the person acts on it in one of them. */
export function useReviewPrompt() {
  const [pending, setPending] = useState<string | null>(null)
  const [startedDay, setStartedDay] = useState<string>()
  const [dismissed, setDismissed] = useState<string | null>(null)
  useEffect(() => {
    let alive = true,
      checking = false
    const check = async () => {
      if (checking || document.visibilityState !== 'visible') return
      checking = true
      try {
        const fresh = await reviewRequest<ReviewPromptStatus>('status')
        if (alive) {
          setPending(fresh.pending)
          setStartedDay(fresh.startedDay)
        }
      } catch {
        /* A disconnected service must not interrupt another screen. */
      } finally {
        checking = false
      }
    }
    void check()
    const timer = window.setInterval(() => {
      void check()
    }, 15_000)
    window.addEventListener('focus', check)
    document.addEventListener('visibilitychange', check)
    return () => {
      alive = false
      clearInterval(timer)
      window.removeEventListener('focus', check)
      document.removeEventListener('visibilitychange', check)
    }
  }, [])
  return { promptDay: pending === dismissed ? null : pending, dismissPrompt: setDismissed, startedDay }
}

const JOB_LABELS: Partial<Record<ReviewJob['status'], string>> = {
  done: 'Ready',
  missing: 'Missing',
  skipped: 'Skipped',
}

function JobStatusMark({ status }: { status: ReviewJob['status'] }) {
  return (
    <span className="sky-review-job-mark" data-status={status} aria-hidden="true">
      {status === 'done' ? (
        <ReviewIcon name="check" size={14} />
      ) : status === 'running' ? (
        <Loader size={13} color="var(--sky-accent)" />
      ) : status === 'error' ? (
        <ReviewIcon name="alert" size={14} />
      ) : (
        <span className="sky-review-job-dot" />
      )}
    </span>
  )
}

function Job({
  job,
  retry,
  rerun,
  stop,
  busy,
}: {
  job: ReviewJob
  retry: () => void
  rerun?: () => void
  /** Offered while the job runs; a job without one runs to its end. */
  stop?: () => void
  busy: boolean
}) {
  return (
    <div className="sky-review-job" data-status={job.status}>
      <JobStatusMark status={job.status} />
      <div className="sky-review-job-copy">
        <strong>{job.title}</strong>
        <span className="sky-review-detail">
          {job.status === 'running'
            ? 'Running…'
            : job.status === 'waiting'
              ? 'Waiting'
              : (job.message ?? JOB_LABELS[job.status] ?? '')}
        </span>
      </div>
      {job.status === 'running' && stop && (
        <Button size="compact-sm" className="sky-review-btn-soft" loading={busy} onClick={stop}>
          Stop
        </Button>
      )}
      {(job.status === 'error' || job.status === 'stopped' || job.status === 'missing' || job.status === 'skipped') && (
        <Button
          size="compact-sm"
          variant={job.status === 'error' ? 'primary' : 'secondary'}
          className={job.status === 'error' ? undefined : 'sky-review-btn-soft'}
          loading={busy}
          onClick={retry}
        >
          {job.status === 'stopped' ? 'Start again' : job.status === 'error' ? 'Retry' : 'Run'}
        </Button>
      )}
      {job.status === 'done' && rerun && (
        <Button
          size="compact-sm"
          className="sky-review-btn-soft"
          disabled={busy}
          aria-label={`Rerun ${job.title}`}
          onClick={rerun}
        >
          Rerun
        </Button>
      )}
    </div>
  )
}

/** Report the background day start and let the person retry a failure. */
function StartLine({ start, busy, retry }: { start: ReviewStart; busy: boolean; retry: () => void }) {
  if (start.status === 'error')
    return (
      <div className="sky-review-error" role="alert">
        <div className="sky-review-error-body">
          <ReviewIcon name="alert" size={18} />
          <div>
            <strong>Sky couldn’t start {start.weekday}</strong>
            <p>{start.message ?? 'day:start did not finish.'}</p>
          </div>
        </div>
        <Button size="compact-sm" className="sky-review-btn-soft" loading={busy} onClick={retry}>
          Try again
        </Button>
      </div>
    )
  return (
    <p className="sky-review-start" data-status={start.status} role="status">
      <SunIcon size={14} />
      <span>{start.status === 'running' ? `Starting ${start.weekday}…` : `${start.weekday} has started.`}</span>
    </p>
  )
}

function TrackingAnswers({
  item,
  day,
  initial,
  onDraft,
  onSave,
  busy,
}: {
  item: ReviewItem
  day: string
  initial: Record<string, string>
  onDraft: (values: Record<string, string>) => Promise<void>
  onSave: (values: Record<string, string>) => void
  busy: boolean
}) {
  const [values, setValues] = useState(initial)
  const [error, setError] = useState<string | null>(null)
  const hasValue = (item.tracker?.columns ?? []).some((column) => (values[column.name] ?? '').trim() !== '')
  const edit = (name: string, value: string) => {
    const next = { ...values, [name]: value }
    setValues(next)
    void onDraft(next).then(
      () => setError(null),
      () => setError('This draft has not saved. Keep this review open and try again.'),
    )
  }
  return (
    <form
      className="sky-review-fields"
      onSubmit={(event) => {
        event.preventDefault()
        if (!busy && !item.blocked) onSave(values)
      }}
    >
      <div className="sky-review-field-grid">
        {item.tracker?.columns.map((column) => (
          <TextInput
            key={column.name}
            label={`${column.name}${column.unit ? ` (${column.unit})` : ''}`}
            value={values[column.name] ?? ''}
            disabled={busy || Boolean(item.blocked)}
            onChange={(event) => edit(column.name, event.currentTarget.value)}
          />
        ))}
      </div>
      {error && (
        <p className="sky-review-field-error" role="alert">
          {error}
        </p>
      )}
      <Button
        type="submit"
        size="sm"
        variant={hasValue ? 'primary' : 'secondary'}
        className={hasValue ? undefined : 'sky-review-btn-soft'}
        loading={busy}
        disabled={Boolean(item.blocked)}
      >
        Save for {day}
      </Button>
    </form>
  )
}

export function DayReviewDialog({
  day,
  prompted = false,
  onEngage,
  onClose,
  onChanged,
  navigate,
  onImportMeeting,
}: {
  day: string
  /** Shown by the return prompt rather than opened by the person. */
  prompted?: boolean
  /** The person acted in a prompted review, which makes it theirs to keep open. */
  onEngage?: () => void
  onClose: () => void
  onChanged: () => void
  navigate: (href: string) => void
  onImportMeeting: (files: File[], meeting: MeetingImport) => void
}) {
  const phone = useMediaQuery('(max-width: 900px)') ?? false
  const [view, setView] = useState<ReviewView | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [savingDraft, setSavingDraft] = useState(false)
  const closing = useRef(false)
  const fileInput = useRef<HTMLInputElement>(null)
  const importMeeting = useRef<ReviewItem['meeting']>(undefined)
  const generation = useRef(0)
  const working = useRef(false)
  const heading = useRef<HTMLHeadingElement>(null)
  const bodyScroll = useRef<HTMLDivElement>(null)
  const drafts = useRef<Record<string, Record<string, string>>>({})
  const draftWrites = useRef(Promise.resolve())
  const pendingDrafts = useRef(0)
  const failedDrafts = useRef(new Set<string>())
  // Until the person acts in a prompted review, every tab shows it, and a tab dropping its copy never pauses it.
  const engaged = useRef(!prompted)
  const engage = (keep = true) => {
    if (engaged.current) return
    engaged.current = true
    void reviewRequest(`${day}/acknowledge`, {}).catch(() => {})
    if (keep) onEngage?.()
  }
  const visibleSteps = view?.steps ?? [...REVIEW_STEPS]
  const step = view?.step ?? visibleSteps[0]
  const stepIndex = Math.max(0, visibleSteps.indexOf(step))
  useDialogTitle(view ? `sky · Review ${day} · ${steps[step].label}` : `sky · Review ${day}`)
  useEffect(() => {
    if (bodyScroll.current) bodyScroll.current.scrollTop = 0
    if (view?.step) heading.current?.focus()
  }, [view?.step])
  useEffect(() => {
    let alive = true
    const read = async (open: boolean) => {
      if (working.current || closing.current) return
      const version = generation.current
      try {
        const fresh = await reviewRequest<ReviewView>(
          open ? `${day}/open` : day,
          open ? (engaged.current ? {} : { prompted: true }) : undefined,
        )
        if (alive && !closing.current && version === generation.current) {
          setView(fresh)
          if (open) setError(null)
        }
      } catch (e) {
        if (alive) setError((e as Error).message)
      }
    }
    void read(true)
    const interval = window.setInterval(() => {
      void read(false)
    }, 4000)
    const pause = () => {
      if (engaged.current) void reviewRequest(`${day}/close`, {}).catch(() => {})
    }
    window.addEventListener('pagehide', pause)
    return () => {
      alive = false
      clearInterval(interval)
      window.removeEventListener('pagehide', pause)
      if (!closing.current) pause()
    }
  }, [day])
  const saveDraft = (id: string, values: Record<string, string>) => {
    drafts.current[id] = values
    pendingDrafts.current++
    setSavingDraft(true)
    const write = draftWrites.current.then(async () => {
      try {
        await reviewRequest(`${day}/draft`, { id, values })
        failedDrafts.current.delete(id)
      } catch (e) {
        failedDrafts.current.add(id)
        throw e
      } finally {
        if (--pendingDrafts.current === 0) setSavingDraft(false)
      }
    })
    draftWrites.current = write.catch(() => {})
    return write
  }
  const flushDrafts = async () => {
    await draftWrites.current
    for (const id of failedDrafts.current) await saveDraft(id, drafts.current[id])
  }
  const run = async (id: string, action: () => Promise<ReviewView>) => {
    if (working.current || closing.current) return
    working.current = true
    generation.current++
    setBusy(id)
    setError(null)
    try {
      await flushDrafts()
      const fresh = await action()
      setView(fresh)
      onChanged()
    } catch (e) {
      setError((e as Error).message)
    } finally {
      generation.current++
      working.current = false
      setBusy(null)
    }
  }
  const answer = (item: ReviewItem, action: 'skip' | 'apply', values?: Record<string, string>) =>
    run(item.id, () => reviewRequest(`${day}/answer`, { id: item.id, action, values }))
  const close = async (after = onClose) => {
    if (working.current || closing.current) return
    closing.current = true
    engage(false)
    setBusy('close')
    try {
      await flushDrafts()
      await reviewRequest(`${day}/close`, {})
      onChanged()
      after()
    } catch (e) {
      closing.current = false
      setError(`Could not save the pause: ${(e as Error).message}`)
    } finally {
      setBusy(null)
    }
  }
  const openSource = (href: string) => {
    void close(() => navigate(href))
  }
  const items = view?.items.filter((item) => reviewItemStep(item) === step) ?? []
  const standardItems = step === 'important' ? [] : items
  // Todos are copied and reminders moved, so each of those steps names its own action.
  const carrying = step === 'carry' ? 'copy' : step === 'reminder' ? 'move' : null
  const ready = items.filter((item) => !item.blocked).slice(0, 100)
  const history = Object.entries<ReviewView['answers'][string]>(view?.answers ?? {}).filter(
    ([, answer]) => reviewItemStep(answer.item) === step && !(step === 'important' && answer.result === 'done'),
  )
  const completed = step === 'important' ? (view?.completedMostImportant ?? []) : []
  const pending = view?.items.length ?? 0
  const recapsDone = view?.recaps.filter((job) => job.status === 'done').length ?? 0
  const recapsTotal = view?.recaps.length ?? 0
  const recapFailed = view?.recaps.some((job) => job.status === 'error') ?? false
  // What holds the summary back until the person runs or skips it.
  const recapsHolding = view?.recaps.filter((job) => job.status === 'missing' || job.status === 'error') ?? []
  const runRecaps = (action: 'run' | 'rerun' | 'skip', ids: string[]) =>
    void run(`recaps-${action}`, () => reviewRequest(`${day}/recaps`, { action, ids }))
  const goTo = (next: ReviewStep, skip = false) =>
    void run('step', () =>
      reviewRequest(`${day}/step`, { step: next, ...(skip ? { skipIds: items.map((item) => item.id) } : {}) }),
    )
  const headingDate = reviewHeadingDate(day, view?.today)
  const startBanner = view?.start && view.start.status !== 'error' ? view.start : null
  const startError = view?.start && view.start.status === 'error' ? view.start : null
  const saveTone = busy || savingDraft ? 'saving' : failedDrafts.current.size ? 'error' : 'saved'
  const recapTone = recapFailed ? 'error' : recapsTotal > 0 && recapsDone === recapsTotal ? 'done' : 'pending'
  const summaryState = view?.summaryHref
    ? 'ready'
    : view?.summary.status === 'running'
      ? 'running'
      : view?.summary.status === 'error' || view?.summary.status === 'stopped'
        ? 'error'
        : 'waiting'
  const stepBadge =
    step === 'summary'
      ? view?.summaryHref
        ? { label: 'Ready', tone: 'done' as const }
        : view?.summary.status === 'running'
          ? { label: 'Writing…', tone: 'live' as const }
          : null
      : step === 'chat'
        ? view?.chats.length
          ? { label: `${view.chats.length} open`, tone: 'neutral' as const }
          : { label: 'None open', tone: 'done' as const }
        : items.length > 0
          ? { label: `${items.length} left`, tone: 'live' as const }
          : { label: 'All clear', tone: 'done' as const }
  const importantRow = (item: ReviewItem, done: boolean) => (
    <MostImportantReviewItem
      key={item.id}
      item={item}
      completed={done}
      busy={Boolean(busy)}
      initialOutcome={drafts.current[item.id]?.outcome ?? view?.drafts[item.id]?.outcome ?? ''}
      onDraft={(outcome) => saveDraft(item.id, { outcome })}
      onSave={(outcome) => void run(item.id, () => reviewRequest(`${day}/outcome`, { id: item.id, outcome }))}
      onDone={() => void answer(item, 'apply')}
      onCopy={() => void run(item.id, () => reviewRequest(`${day}/copy`, { ids: [item.id] }))}
      onSkip={() => void answer(item, 'skip')}
      openSource={openSource}
    />
  )
  const content = (
    <div className="sky-review" onPointerDownCapture={() => engage()} onKeyDownCapture={() => engage()}>
      <input
        ref={fileInput}
        type="file"
        hidden
        accept=".txt,.md,.vtt,.srt,.m4a,.mp3,.wav,.mp4"
        onChange={(event) => {
          const files = Array.from(event.currentTarget.files ?? []) as File[]
          event.currentTarget.value = ''
          const meeting = importMeeting.current
          if (files.length && meeting)
            void close(() => {
              onClose()
              onImportMeeting(files, meeting)
            })
        }}
      />
      {startBanner && (
        <div className="sky-review-start-row">
          <StartLine
            start={startBanner}
            busy={busy === 'start'}
            retry={() => void run('start', () => reviewRequest(`${day}/start`, {}))}
          />
        </div>
      )}
      {view?.hasDay && <ReviewSteps view={view} busy={Boolean(busy)} goTo={goTo} />}
      <div className="sky-review-body" ref={bodyScroll}>
        {!!view?.decisionsToConfirm && (
          <a className="sky-review-decisions" href="/future/decisions" target="_blank" rel="noopener noreferrer">
            <span className="sky-review-decisions-icon" aria-hidden="true">
              <ReviewIcon name="compass" size={17} />
            </span>
            <span className="sky-review-decisions-text">
              Review {view.decisionsToConfirm} {view.decisionsToConfirm === 1 ? 'decision' : 'decisions'} from your
              recent notes
            </span>
            <span className="sky-review-decisions-arrow" aria-hidden="true">
              <ReviewIcon name="arrow-up-right" size={16} />
            </span>
          </a>
        )}
        {startError && (
          <StartLine
            start={startError}
            busy={busy === 'start'}
            retry={() => void run('start', () => reviewRequest(`${day}/start`, {}))}
          />
        )}
        {error && (
          <div className="sky-review-error" role="alert">
            <div className="sky-review-error-body">
              <ReviewIcon name="alert" size={18} />
              <div>
                <p>{error}</p>
              </div>
            </div>
            <Button
              size="compact-sm"
              className="sky-review-btn-soft"
              disabled={Boolean(busy)}
              onClick={() => void run('refresh', () => reviewRequest(`${day}/refresh`, {}))}
            >
              Refresh review
            </Button>
          </div>
        )}
        {!view ? (
          <div className="sky-review-loading" role="status">
            <Loader size="sm" color="var(--sky-accent)" />
            <span>Loading review…</span>
          </div>
        ) : !view.hasDay ? (
          <section className="sky-review-section">
            <div className="sky-review-empty">
              <div className="sky-review-empty-copy">
                <h3>No day record for {day}</h3>
                <p>There is nothing to carry over or summarize. You can start a day from Today when you’re ready.</p>
              </div>
            </div>
          </section>
        ) : (
          <div className="sky-review-stage" key={step}>
            <header className="sky-review-step-head">
              <div className="sky-review-eyebrow-row">
                <p className="sky-review-eyebrow">
                  <span>
                    Step {stepIndex + 1} of {visibleSteps.length}
                  </span>
                  <span className="sky-review-eyebrow-step">{steps[step].label}</span>
                </p>
                {stepBadge && (
                  <span className="sky-review-pill" data-tone={stepBadge.tone}>
                    {stepBadge.tone === 'done' && <ReviewIcon name="check" size={12} />}
                    {stepBadge.label}
                  </span>
                )}
              </div>
              <h2 ref={heading} tabIndex={-1}>
                {steps[step].title}
              </h2>
              <p className="sky-review-step-desc">{steps[step].description}</p>
            </header>
            {step === 'chat' ? (
              <section className="sky-review-section" aria-label="Continuing chats">
                {view.chats.length ? (
                  view.chats.map((chat) => (
                    <div className="sky-review-item" data-kind="chat" key={chat.id}>
                      <div className="sky-review-item-main">
                        <span className="sky-review-lead" data-tone="chat" aria-hidden="true">
                          <ReviewIcon name="chat" size={16} />
                        </span>
                        <div className="sky-review-copy">
                          <strong>{chat.title}</strong>
                          <p className="sky-review-meta">
                            Started {reviewShortDate(chat.started)}
                            {chat.lastActive ? ` · Last active ${reviewShortDate(chat.lastActive)}` : ''}
                          </p>
                          <span className="sky-review-pill" data-tone={chat.saves ? 'neutral' : 'warn'}>
                            {chat.saves ? 'Stays open in Today' : 'Temporary · not in summary'}
                          </span>
                        </div>
                      </div>
                      <div className="sky-review-actions sky-review-chat-actions sky-review-sub-indent">
                        <Button
                          size="sm"
                          className="sky-review-btn-soft"
                          disabled={Boolean(busy)}
                          onClick={() =>
                            openSource(
                              `/thread/${encodeURIComponent(chat.id)}?returnTo=${encodeURIComponent(`/${day}?review=${day}`)}`,
                            )
                          }
                        >
                          Open chat
                        </Button>
                        {chat.saves && (
                          <Button
                            size="sm"
                            className="sky-review-btn-soft"
                            disabled={Boolean(busy) || chat.busy}
                            loading={busy === chat.id}
                            onClick={() => void run(chat.id, () => reviewRequest(`${day}/chat/close`, { id: chat.id }))}
                          >
                            {chat.busy ? 'Chat is working…' : 'Save & close'}
                          </Button>
                        )}
                      </div>
                    </div>
                  ))
                ) : (
                  <div className="sky-review-empty">
                    <span className="sky-review-empty-mark" aria-hidden="true">
                      <ReviewIcon name="check" size={18} />
                    </span>
                    <div className="sky-review-empty-copy">
                      <h3>All clear</h3>
                      <p>{steps.chat.empty}</p>
                    </div>
                  </div>
                )}
                <p className="sky-review-hint">
                  <ReviewIcon name="info" size={15} />
                  <span>Open chats carry forward automatically. They don’t hold up your daily summary.</span>
                </p>
              </section>
            ) : step === 'summary' ? (
              <>
                <section className="sky-review-summary" data-state={summaryState} aria-label="Daily Summary">
                  {view.summaryHref ? (
                    <div className="sky-review-summary-ready">
                      <span className="sky-review-summary-emblem" data-tone="done" aria-hidden="true">
                        <ReviewIcon name="check" size={20} />
                      </span>
                      <div className="sky-review-summary-copy">
                        <h3>Your summary is ready</h3>
                        <p>Your review is saved. Open the summary whenever you’re ready.</p>
                        <div className="sky-review-actions">
                          <Button
                            variant="primary"
                            rightSection={<ReviewIcon name="arrow-right" size={15} />}
                            onClick={() => openSource(view.summaryHref!)}
                            disabled={Boolean(busy)}
                          >
                            Read summary
                          </Button>
                        </div>
                      </div>
                    </div>
                  ) : view.summary.status === 'waiting' ? (
                    <div className="sky-review-summary-ready">
                      <span
                        className="sky-review-summary-emblem"
                        data-tone={pending || recapsHolding.length ? 'waiting' : 'live'}
                        aria-hidden="true"
                      >
                        {pending || recapsHolding.length ? (
                          <ReviewIcon name="sparkle" size={19} />
                        ) : (
                          <Loader size={18} color="var(--sky-accent)" />
                        )}
                      </span>
                      <div className="sky-review-summary-copy">
                        <h3>
                          {pending
                            ? 'A few things still need a decision'
                            : recapsHolding.length
                              ? 'Some recaps aren’t ready'
                              : 'Bringing your day together'}
                        </h3>
                        <p>
                          {pending
                            ? 'Handle or skip the remaining items, and Sky will generate your summary automatically.'
                            : recapsHolding.length
                              ? 'Run them so your summary includes them, or write the summary without them.'
                              : 'Your summary will start automatically as soon as the running recaps finish.'}
                        </p>
                        {!pending && recapsHolding.length > 0 && (
                          <div className="sky-review-actions">
                            <Button
                              variant="primary"
                              disabled={Boolean(busy)}
                              loading={busy === 'recaps-run'}
                              onClick={() =>
                                runRecaps(
                                  'run',
                                  recapsHolding.map((job) => job.id),
                                )
                              }
                            >
                              Run missing recaps ({recapsHolding.length})
                            </Button>
                            <Button
                              variant="secondary"
                              className="sky-review-btn-soft"
                              disabled={Boolean(busy)}
                              loading={busy === 'recaps-skip'}
                              onClick={() =>
                                runRecaps(
                                  'skip',
                                  recapsHolding.map((job) => job.id),
                                )
                              }
                            >
                              Write summary without them
                            </Button>
                          </div>
                        )}
                        {pending > 0 && (
                          <div className="sky-review-actions">
                            <Button
                              variant="primary"
                              disabled={Boolean(busy)}
                              onClick={() =>
                                goTo(
                                  visibleSteps.find((candidate) =>
                                    view.items.some((item) => reviewItemStep(item) === candidate),
                                  ) ?? reviewItemStep(view.items[0]),
                                )
                              }
                            >
                              Review remaining items ({pending})
                            </Button>
                          </div>
                        )}
                      </div>
                    </div>
                  ) : (
                    <Job
                      job={view.summary}
                      busy={Boolean(busy)}
                      retry={() => void run('summary', () => reviewRequest(`${day}/retry`, { id: 'summary' }))}
                      stop={() => void run('stop', () => reviewRequest(`${day}/stop`, { id: 'summary' }))}
                    />
                  )}
                </section>
                <section className="sky-review-recaps" aria-label="Activity Recaps">
                  <div className="sky-review-recaps-head">
                    <h3>Activity Recaps</h3>
                    <span
                      className="sky-review-pill"
                      data-tone={
                        recapFailed ? 'error' : recapsTotal > 0 && recapsDone === recapsTotal ? 'done' : 'neutral'
                      }
                    >
                      {recapsDone} of {recapsTotal} ready
                    </span>
                  </div>
                  <div className="sky-review-jobs">
                    {view.recaps.map((job) => (
                      <Job
                        key={job.id}
                        job={job}
                        busy={Boolean(busy)}
                        retry={() => runRecaps('run', [job.id])}
                        rerun={() => runRecaps('rerun', [job.id])}
                      />
                    ))}
                  </div>
                </section>
              </>
            ) : (
              <>
                {carrying && items.length > 0 && (
                  <div className="sky-review-carry">
                    <span>
                      {carrying === 'copy'
                        ? `Copying to ${reviewWeekdayDate(view.today)} keeps them on this day, not completed.`
                        : `Moving to ${reviewWeekdayDate(view.today)} takes them off this day.`}
                    </span>
                    <Button
                      variant="primary"
                      size="sm"
                      disabled={Boolean(busy) || !ready.length}
                      loading={busy === carrying}
                      onClick={() =>
                        void run(carrying, () =>
                          reviewRequest(`${day}/${carrying}`, { ids: ready.map((item) => item.id) }),
                        )
                      }
                    >
                      {carrying === 'copy' ? 'Copy' : 'Move'} to today{ready.length ? ` (${ready.length})` : ''}
                    </Button>
                  </div>
                )}
                <section className="sky-review-section" aria-label={steps[step].label}>
                  {!items.length && !completed.length && (
                    <div className="sky-review-empty" role="status">
                      <span className="sky-review-empty-mark" aria-hidden="true">
                        <ReviewIcon name="check" size={18} />
                      </span>
                      <div className="sky-review-empty-copy">
                        <h3>{history.length ? 'All set here' : 'Nothing to catch up on'}</h3>
                        <p>
                          {history.length
                            ? 'Your choices are saved. You can continue to the next step.'
                            : steps[step].empty}
                        </p>
                      </div>
                    </div>
                  )}
                  {step === 'important' && items.map((item) => importantRow(item, false))}
                  {standardItems.map((item) => {
                    const leadIcon =
                      item.kind === 'streak'
                        ? { name: 'streak' as const, tone: 'streak' }
                        : item.kind === 'meeting'
                          ? { name: 'meeting' as const, tone: 'meeting' }
                          : item.kind === 'check'
                            ? { name: 'alert' as const, tone: 'warn' }
                            : null
                    return (
                      <div
                        className="sky-review-item"
                        data-kind={item.kind}
                        data-blocked={Boolean(item.blocked) || undefined}
                        key={item.id}
                      >
                        <div className="sky-review-row">
                          <div className="sky-review-item-main">
                            {leadIcon && (
                              <span className="sky-review-lead" data-tone={leadIcon.tone} aria-hidden="true">
                                <ReviewIcon name={leadIcon.name} size={16} />
                              </span>
                            )}
                            <div className="sky-review-copy">
                              <strong>{item.title}</strong>
                              {item.detail &&
                                !isReminder(item) &&
                                (item.kind === 'carry' ? (
                                  <span className="sky-review-list-tag">{item.detail}</span>
                                ) : (
                                  <p>{item.detail}</p>
                                ))}
                              {item.blocked && (
                                <p className="sky-review-blocked">
                                  <ReviewIcon name="alert" size={14} />
                                  <span>{item.blocked} You can skip it here.</span>
                                </p>
                              )}
                            </div>
                          </div>
                          <div className="sky-review-actions">
                            {(item.kind === 'streak' || item.kind === 'carry') && (
                              <Button
                                variant={item.kind === 'carry' ? 'secondary' : 'primary'}
                                className={
                                  item.kind === 'carry' ? 'sky-review-btn-soft sky-review-btn-done' : undefined
                                }
                                leftSection={<ReviewIcon name="check" size={14} />}
                                size="sm"
                                disabled={Boolean(busy) || Boolean(item.blocked)}
                                onClick={() => void answer(item, 'apply')}
                              >
                                Done
                              </Button>
                            )}
                            {item.kind === 'meeting' && item.meeting && (
                              <Button
                                variant="primary"
                                leftSection={<ReviewIcon name="upload" size={14} />}
                                size="sm"
                                disabled={Boolean(busy)}
                                onClick={() => {
                                  importMeeting.current = item.meeting
                                  fileInput.current?.click()
                                }}
                              >
                                Import notes
                              </Button>
                            )}
                            <Button
                              size="sm"
                              className="sky-review-btn-quiet"
                              disabled={Boolean(busy)}
                              onClick={() => void answer(item, 'skip')}
                            >
                              Skip
                            </Button>
                          </div>
                        </div>
                        {item.href && (item.kind === 'meeting' || item.kind === 'check' || item.blocked) && (
                          <div
                            className={
                              leadIcon ? 'sky-review-sub-action sky-review-sub-indent' : 'sky-review-sub-action'
                            }
                          >
                            <button
                              type="button"
                              className="sky-review-link"
                              disabled={Boolean(busy)}
                              onClick={() => openSource(item.href!)}
                            >
                              <span>Open {item.kind === 'check' ? 'source' : 'record'}</span>
                              <ReviewIcon name="arrow-right" size={14} />
                            </button>
                          </div>
                        )}
                        {item.kind === 'tracking' && !item.blocked && (
                          <TrackingAnswers
                            key={item.id}
                            item={item}
                            day={day}
                            initial={drafts.current[item.id] ?? view.drafts[item.id] ?? {}}
                            onDraft={(values) => saveDraft(item.id, values)}
                            busy={Boolean(busy)}
                            onSave={(values) => void answer(item, 'apply', values)}
                          />
                        )}
                      </div>
                    )
                  })}
                  {completed.map((item) => importantRow(item, true))}
                </section>
                {step === 'streak' && items.length > 0 && (
                  <p className="sky-review-hint">
                    <ReviewIcon name="info" size={15} />
                    <span>Skip leaves the streak unchanged. An uncompleted past day still counts as missed.</span>
                  </p>
                )}
                {history.length > 0 && (
                  <details className="sky-review-history" key={step} open={step === 'important' || undefined}>
                    <summary>
                      <ReviewIcon name="chevron-down" size={15} />
                      <span>{history.length} handled or skipped</span>
                    </summary>
                    <div className="sky-review-history-list">
                      {history.map(([id, answer]) => (
                        <div className="sky-review-history-row" key={id}>
                          <div className="sky-review-history-copy">
                            <span>{answer.item.title}</span>
                            <small className="sky-review-history-outcome" data-result={answer.result}>
                              {answer.result === 'moved' ? (
                                `Moved to ${answer.target}`
                              ) : answer.result === 'copied' ? (
                                <a href={`/${answer.target}?view=record`}>Copied to {answer.target}</a>
                              ) : answer.result === 'skipped' ? (
                                answer.item.kind === 'important' ? (
                                  'Left on this day'
                                ) : (
                                  'Skipped'
                                )
                              ) : (
                                'Done'
                              )}
                            </small>
                          </div>
                          {answer.result === 'skipped' && (
                            <Button
                              size="compact-sm"
                              className="sky-review-btn-soft"
                              disabled={Boolean(busy)}
                              onClick={() =>
                                void run(id, () => reviewRequest(`${day}/answer`, { id, action: 'restore' }))
                              }
                            >
                              Review again
                            </Button>
                          )}
                        </div>
                      ))}
                    </div>
                  </details>
                )}
              </>
            )}
          </div>
        )}
      </div>
      <footer className="sky-review-footer">
        {view?.hasDay && (
          <div className="sky-review-status">
            <span className="sky-review-save-state" data-tone={saveTone} role="status">
              <span className="sky-review-status-dot" aria-hidden="true" />
              {busy || savingDraft
                ? 'Saving…'
                : failedDrafts.current.size
                  ? 'Draft not saved'
                  : 'Progress saved · Return anytime'}
            </span>
            {step !== 'summary' && (
              <button
                type="button"
                className="sky-review-recap-pill"
                data-tone={recapTone}
                disabled={Boolean(busy)}
                onClick={() => goTo('summary')}
              >
                <span className="sky-review-status-dot" aria-hidden="true" />
                <span>
                  {recapFailed
                    ? 'Recap needs attention'
                    : recapsDone === recapsTotal
                      ? 'Recaps ready'
                      : `Recaps · ${recapsDone} of ${recapsTotal} ready`}
                </span>
                <ReviewIcon name="arrow-right" size={13} />
              </button>
            )}
          </div>
        )}
        <div className="sky-review-footer-actions">
          <Button variant="secondary" disabled={Boolean(busy)} loading={busy === 'close'} onClick={() => void close()}>
            Close for now
          </Button>
          {view?.hasDay && (
            <div className="sky-review-navigation">
              {stepIndex > 0 && (
                <Button
                  className="sky-review-btn-soft"
                  disabled={Boolean(busy)}
                  onClick={() => goTo(visibleSteps[stepIndex - 1])}
                >
                  Back
                </Button>
              )}
              {step !== 'summary' && (
                <Button
                  variant={items.length ? 'secondary' : 'primary'}
                  className={items.length ? 'sky-review-btn-soft' : undefined}
                  disabled={Boolean(busy)}
                  loading={busy === 'step'}
                  rightSection={<ReviewIcon name="arrow-right" size={15} />}
                  onClick={() => goTo(visibleSteps[stepIndex + 1], items.length > 0)}
                >
                  {items.length ? (history.length ? 'Skip remaining' : 'Skip this step') : 'Continue'}
                </Button>
              )}
            </div>
          )}
        </div>
      </footer>
    </div>
  )
  const dialogProps = {
    opened: true,
    onClose: () => void close(),
    title: (
      <span className="sky-review-title-wrap">
        <span className="sky-review-title-kicker">
          <span>Day Review</span> <span className="sky-review-title-ymd">{day}</span>
          {headingDate.relative && <span className="sky-review-title-rel">{headingDate.relative}</span>}
        </span>
        <span className="sky-review-title-main">{headingDate.full}</span>
      </span>
    ),
    classNames: {
      content: 'sky-review-dialog-content',
      header: 'sky-review-dialog-header',
      body: 'sky-review-dialog-body',
    },
    closeButtonProps: { 'aria-label': 'Close review and save your place', disabled: Boolean(busy) },
  }
  return phone ? (
    <Drawer {...dialogProps} position="bottom" size="94%">
      {content}
    </Drawer>
  ) : (
    <Modal {...dialogProps} size={780} centered>
      {content}
    </Modal>
  )
}
