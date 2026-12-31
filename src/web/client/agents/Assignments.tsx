import { Button, Textarea } from '@mantine/core'
import { type ReactNode, useEffect, useMemo, useRef, useState } from 'react'
import type {
  AgentChat,
  AgentMessage,
  AssignmentCommand,
  AssignmentDetails,
  AssignmentReport,
  AssignmentSummary,
} from '#lib/agents/assignments.ts'
import type { ChatObserver } from '#lib/agents/chatStream.ts'
import { asksForProductChoices, asksForWebAccess, productReport, productReview } from '#lib/agents/productReview.ts'
import { policySummary, selfKey, type AgentSummary, type NotebookAgent } from '#lib/agents/types.ts'
import type { ViewDraftAnswer } from '#lib/views/schema.ts'
import { epochMillisecondsNow, ZonedDateTime } from '#universal/dates/nbdt/mod.ts'
import { sharing } from '../collections/api.ts'
import { lexInline, plainText } from '../editor/wysiwyg/lexer.ts'
import { inPlace } from '../shell/inPlace.ts'
import { ViewFrame } from '../views/ViewFrame.tsx'
import { AgentHeartbeat } from './AgentHeartbeat.tsx'
import { AgentMarkdown } from './AgentMarkdown.tsx'
import { AssignmentLimit } from './AssignmentLimit.tsx'
import { BrokerPanel } from './BrokerPanel.tsx'
import { Conversation } from './Conversation.tsx'
import { HarnessNotice } from './HarnessNotice.tsx'
import { ImagePreview } from './ImagePreview.tsx'
import { chatPicture } from './pictures.ts'
import { ProductReview } from './ProductReview.tsx'
import { PublishedApps } from './PublishedApps.tsx'
import { request, requestChat } from './request.ts'
import { agentHref, agentSettingsHref, agentTabs, agentWorkHref, type AgentTab, type AgentView } from './routes.ts'
import './Assignments.css'

// A redline needs the exact surrounding wording. Ordinary reports can use inert Markdown.
export function DraftText({ text }: { text: string }) {
  const parts = text.split(/(\[-[^\]\n]+?-\]|\{\+[^}\n]+?\+\})/g)
  if (parts.length === 1) return <AgentMarkdown text={text} />
  return parts.map((part, index) => {
    if (index % 2 === 0) return part
    const words = part.slice(2, -2)
    return part.startsWith('[-') ? <del key={index}>{words}</del> : <ins key={index}>{words}</ins>
  })
}

const labels = {
  queued: 'Queued',
  working: 'Working',
  waiting: 'Needs input',
  review: 'Ready for review',
  withdrawn: 'Request withdrawn',
  completed: 'Completed',
  approved: 'Approved',
  canceled: 'Canceled',
  paused: 'Paused',
  failed: 'Needs attention',
}

function Status({ item }: { item: AssignmentSummary }) {
  return (
    <span className="sky-assignment-state" data-state={item.status}>
      {item.dailyLimit || item.scheduleNote
        ? 'At daily limit'
        : item.waitingForAction
          ? 'Waiting for a result'
          : item.status === 'queued' && item.resumeAt
            ? 'In progress'
            : labels[item.status]}
    </span>
  )
}

function resumeTime(utc: string) {
  const local = ZonedDateTime.now()
  const time = new ZonedDateTime(utc, 'UTC').inTimeZone(local.timezone)
  return time.date === local.date ? time.time : time.date + ' ' + time.time
}

function elapsedSince(utc: string) {
  try {
    const started = new ZonedDateTime(utc, 'UTC').epochMilliseconds
    const minutes = Math.max(0, Math.floor((epochMillisecondsNow() - started) / 60_000))
    if (minutes < 1) return 'started just now'
    if (minutes < 60) return `running ${minutes} min`
    const hours = Math.floor(minutes / 60)
    const rem = minutes % 60
    return rem ? `running ${hours}h ${rem}m` : `running ${hours}h`
  } catch {
    return ''
  }
}

type Submit = (command: AssignmentCommand | AgentMessage) => Promise<boolean>

function Review({
  item,
  submit,
  busy,
  compact,
  readOnly,
  workHref,
  openWork,
}: {
  item: AssignmentDetails
  submit: Submit
  busy: boolean
  readOnly?: boolean
  compact?: boolean
  workHref?: (id: string) => string
  openWork?: (id: string) => void
}) {
  const [feedback, setFeedback] = useState('')
  const [guiding, setGuiding] = useState<string>()
  const [revising, setRevising] = useState(false)
  const attempt = useRef<AgentMessage | null>(null)
  const [canceling, setCanceling] = useState(false)
  const { id, revision, status } = item
  const decision = (action: 'cancel' | 'retry' | 'approve' | 'approveApproach' | 'pause' | 'resume') =>
    submit({ id, revision, action })
  const inline = !!openWork && !!item.draft && ['review', 'completed', 'approved'].includes(status)
  const canRespond =
    !openWork && (status === 'review' || status === 'waiting' || (status === 'completed' && revising) || !!guiding)
  const stale = !!guiding && guiding !== item.steeringRevision

  async function respond() {
    if (stale) return
    if (guiding) {
      if (attempt.current?.text !== feedback || attempt.current.replyTo?.revision !== guiding)
        attempt.current = {
          text: feedback,
          requestId: crypto.randomUUID(),
          replyTo: { id, revision: guiding },
          asFeedback: true,
        }
      if (!(await submit(attempt.current))) return
      attempt.current = null
      setGuiding(undefined)
    } else if (!(await submit({ action: 'revise', id, revision, feedback }))) return
    setRevising(false)
    setFeedback('')
  }
  const report = (
    <>
      {!openWork && (
        <details>
          <summary>Brief{item.due && ' · Due ' + item.due}</summary>
          <div className="sky-assignment-text">{item.brief}</div>
          {item.policy && <p>{policySummary(item.policy)}</p>}
          {item.feedback && (
            <>
              <strong>Your Feedback</strong>
              {item.feedbackStatus?.status === 'received' && (
                <div>The agent picked up your latest feedback in a run.</div>
              )}
              <div className="sky-assignment-text">{item.feedback}</div>
            </>
          )}
        </details>
      )}
      {!openWork && item.preview?.report && (
        <div className="sky-assignment-text">
          <DraftText text={item.preview.report} />
        </div>
      )}
      {item.draft && (
        <div className="sky-assignment-draft">
          {(!inline || status === 'approved' || status === 'completed') && (
            <h3>
              {status === 'completed'
                ? 'Verified Result'
                : status === 'approved'
                  ? 'Approved Draft'
                  : status === 'review'
                    ? 'Draft'
                    : 'Latest Draft'}
            </h3>
          )}
          {/* Guest output stays inert. Embedded images or links must never issue requests from the owner’s browser. */}
          <div className="sky-assignment-text">
            <DraftText text={item.draft} />
          </div>
        </div>
      )}
    </>
  )
  return (
    <article className="sky-assignment-review" data-compact={compact || undefined} data-inline={inline || undefined}>
      {!compact && (
        <div className="sky-assignment-heading">
          <h3>
            {openWork && workHref ? (
              <a
                className="sky-agent-work-link"
                href={workHref(id)}
                onClick={(event) => inPlace(event, () => openWork(id))}
                aria-label={'View work · ' + item.title}
              >
                {item.title} ›
              </a>
            ) : (
              item.title
            )}
          </h3>
          <Status item={item} />
        </div>
      )}
      <div aria-live="polite">
        <AgentMarkdown text={item.summary} />
        {item.preview && (item.preview.summary !== item.summary || item.preview.question) && (
          <div className="sky-assignment-preview">
            {item.preview.summary !== item.summary && <AgentMarkdown text={item.preview.summary} />}
            {item.preview.question && <AgentMarkdown text={item.preview.question} />}
          </div>
        )}
        {item.waitingForAction && (
          <p className="sky-assignment-resume">
            Sky checks the pending actions and resumes work when a result changes.
          </p>
        )}
        {!item.scheduleNote && item.resumeAt && (
          <p className="sky-assignment-resume">Continues on the next check after {resumeTime(item.resumeAt)}.</p>
        )}
        {(item.attemptCount !== undefined || item.runStartedAt) && (
          <p className="sky-assignment-meta">
            {item.attemptCount !== undefined &&
              (item.attemptCount === 1 ? '1 attempt' : `${item.attemptCount} attempts`)}
            {item.attemptCount !== undefined && item.runStartedAt && elapsedSince(item.runStartedAt) && ' · '}
            {item.runStartedAt && elapsedSince(item.runStartedAt)}
          </p>
        )}
        {!openWork && item.todos && item.todos.length > 0 && (
          <section className="sky-assignment-todos" aria-label="Progress Checklist">
            <h4>
              Progress · {item.todos.filter((t) => t.done).length} of {item.todos.length} done
            </h4>
            <ul>
              {item.todos.map((todo, idx) => (
                <li key={idx} data-done={todo.done || undefined} data-blocked={todo.blockedBy ? true : undefined}>
                  <span aria-hidden="true">{todo.done ? '✓' : todo.blockedBy ? '⏸' : '○'}</span>
                  <span>
                    {todo.title}
                    {!todo.done && todo.blockedBy && (
                      <small> · Waiting on {todo.blockedBy === 'owner' ? 'your reply' : todo.blockedBy}</small>
                    )}
                  </span>
                </li>
              ))}
            </ul>
          </section>
        )}
        {!openWork &&
          item.verificationReasons &&
          item.verificationReasons.length > 0 &&
          !['approved', 'completed'].includes(status) && (
            <section className="sky-assignment-verification" aria-label="Verification Feedback">
              <h4>Verification Feedback</h4>
              <ul>
                {item.verificationReasons.map((reason, idx) => (
                  <li key={idx}>{reason}</li>
                ))}
              </ul>
            </section>
          )}
      </div>
      {compact ? (
        <details>
          <summary>Full report and assignment details</summary>
          {report}
        </details>
      ) : (
        report
      )}
      {!readOnly && (
        <>
          {canRespond && (
            <Textarea
              label={
                guiding
                  ? 'Feedback for the next step'
                  : status === 'waiting'
                    ? 'Your answer'
                    : 'Feedback for a revision'
              }
              autosize
              minRows={2}
              maxRows={10}
              maxLength={4000}
              disabled={busy}
              value={feedback}
              onChange={(event) => setFeedback(event.currentTarget.value)}
            />
          )}
          {stale && (
            <div role="alert">
              The assignment changed while you were writing. Check the new result before sending.
              <Button variant="subtle" onClick={() => setGuiding(item.steeringRevision)}>
                Use latest version
              </Button>
            </div>
          )}
          <div className="sky-agent-buttons">
            {!openWork && item.steeringRevision && !guiding && (
              <Button
                disabled={busy}
                onClick={() => {
                  setRevising(false)
                  setGuiding(item.steeringRevision)
                }}
              >
                Give feedback
              </Button>
            )}
            {!openWork && status === 'completed' && !revising && !guiding && (
              <Button disabled={busy} onClick={() => setRevising(true)}>
                Ask for changes
              </Button>
            )}
            {item.awaitingGoAhead && status === 'waiting' && (
              <Button
                variant="primary"
                disabled={busy || !!feedback.trim()}
                onClick={() => void decision('approveApproach')}
              >
                Approve approach
              </Button>
            )}
            {status === 'review' && (
              <Button variant="primary" disabled={busy || !!feedback.trim()} onClick={() => void decision('approve')}>
                Approve draft
              </Button>
            )}
            {canRespond && (
              <>
                <Button
                  variant={status === 'waiting' ? 'primary' : 'default'}
                  disabled={busy || stale || !feedback.trim()}
                  onClick={() => void respond()}
                >
                  {guiding
                    ? 'Send feedback'
                    : item.awaitingGoAhead
                      ? 'Revise approach'
                      : status === 'waiting'
                        ? 'Continue with answer'
                        : 'Request changes'}
                </Button>
                {status === 'completed' && revising && !guiding && (
                  <Button
                    variant="subtle"
                    disabled={busy}
                    onClick={() => {
                      setRevising(false)
                      setFeedback('')
                    }}
                  >
                    Cancel
                  </Button>
                )}
              </>
            )}
            {status === 'failed' && (
              <Button disabled={busy} onClick={() => void decision('retry')}>
                Retry drafting
              </Button>
            )}
            {!openWork && item.canResume && (
              <Button disabled={busy} onClick={() => void decision('resume')}>
                Resume work
              </Button>
            )}
            {!openWork && ['queued', 'working', 'waiting', 'failed'].includes(status) && (
              <Button variant="subtle" disabled={busy} onClick={() => void decision('pause')}>
                Pause work
              </Button>
            )}
            {!openWork && !['completed', 'approved', 'canceled'].includes(status) && !canceling && (
              <Button variant="subtle" disabled={busy} onClick={() => setCanceling(true)}>
                Cancel assignment
              </Button>
            )}
            {canceling && (
              <>
                <Button disabled={busy} onClick={() => setCanceling(false)}>
                  Keep working
                </Button>
                <Button
                  disabled={busy}
                  color="red"
                  onClick={async () => {
                    if (await decision('cancel')) setCanceling(false)
                  }}
                >
                  Confirm cancellation
                </Button>
              </>
            )}
          </div>
          {status === 'review' && (
            <p>
              {inline
                ? 'Only this draft. Nothing will be sent.'
                : 'Approves this version only. Nothing will be sent or published.'}
            </p>
          )}
        </>
      )}
    </article>
  )
}

interface Props {
  agent: AgentSummary | NotebookAgent
  children?: ReactNode
  requestCount?: number
  onRequestsChanged?: () => void
  ready: boolean
  navigate: (path: string) => void
  notebook?: string
  view: AgentView
  selected: string | null
}

// Poll the live end without discarding earlier pages or remounting their messages.
function latest(current: AgentChat | undefined, page: AgentChat): AgentChat {
  if (!current || !page.turns.length) return page
  const overlap = current.turns.findIndex((turn) => turn.requestId === page.turns[0].requestId)
  if (overlap <= 0) return page
  return { ...page, before: current.before, turns: [...current.turns.slice(0, overlap), ...page.turns] }
}

export function Assignments({
  agent,
  ready,
  navigate,
  notebook,
  view,
  selected,
  children,
  requestCount,
  onRequestsChanged,
}: Props) {
  const [report, setReport] = useState<AssignmentReport>()
  const [chat, setChat] = useState<AgentChat>()
  const [loadError, setLoadError] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [refresh, refreshNow] = useState(0)
  const showsAssignments = view === 'Chat' || view === 'Work' || view === 'Heartbeat'
  const path = '/' + agent.key
  const active = report?.selected?.id === selected ? report.selected : undefined
  const [sample, selectSample] = useState('')
  const [productTitle, setProductTitle] = useState('')
  const [viewAnswer, setViewAnswer] = useState<ViewDraftAnswer | null>(null)
  const [viewFailed, setViewFailed] = useState(false)
  const activeView =
    view === 'Work' && agent.key !== selfKey && active
      ? active.preview?.view && active.steeringRevision && sample !== 'final'
        ? { revision: active.steeringRevision, preview: true, view: active.preview.view }
        : active.view
          ? { revision: active.revision, preview: false, view: active.view }
          : undefined
      : undefined
  const showInteractiveView = Boolean(activeView && !viewFailed)
  const photoReport =
    !showInteractiveView &&
    view === 'Work' &&
    agent.key !== selfKey &&
    active &&
    ['waiting', 'review', 'completed', 'approved', 'working', 'queued'].includes(active.status)
      ? productReport(active)
      : undefined
  const draft = photoReport?.text ?? ''
  const savedProducts = photoReport?.preview ? active?.products : undefined
  const products = useMemo(() => savedProducts ?? productReview(draft), [draft, savedProducts])
  const title = selected
    ? (products && productTitle ? productTitle + ' · ' : '') + (active?.title || 'Assignment')
    : view
  const workHref = (id: string) => agentWorkHref(agent.key, id)
  const open = (id: string) => navigate(workHref(id))
  useEffect(() => {
    if (view === 'Settings' || view === 'Money' || view === 'Apps') return
    document.title = ['sky', title, agent.name, 'Agents'].join(' · ')
  }, [title, agent.name, view])
  useEffect(() => {
    setLoadError('')
    setError('')
    selectSample('')
    setViewAnswer(null)
    setViewFailed(false)
  }, [view, selected])
  useEffect(() => {
    if (!ready || busy || !showsAssignments) return
    const controller = new AbortController()
    let timer: number
    async function load() {
      let interval = 15000
      try {
        const options = { signal: controller.signal }
        let items: AssignmentSummary[]
        if (view === 'Chat') {
          const page = await request<AgentChat>(path + '/chat', options)
          if (controller.signal.aborted) return
          setChat((current) => latest(current, page))
          items = page.items
          if (page.turns.some((turn) => turn.image?.status === 'creating')) interval = 2500
        } else {
          const data = await request<AssignmentReport>(
            path +
              '/assignments' +
              (selected
                ? '?id=' + encodeURIComponent(selected) + (sample ? '&sample=' + encodeURIComponent(sample) : '')
                : ''),
            options,
          )
          if (controller.signal.aborted) return
          setReport(data)
          if (!sample && data.selected?.invitations && data.selected.steeringRevision)
            selectSample(data.selected.steeringRevision)
          items = data.items
        }
        setLoadError('')
        if (items.some((item) => ['working', 'queued'].includes(item.status))) interval = 4000
      } catch (e) {
        if (!controller.signal.aborted) setLoadError(e instanceof Error ? e.message : 'Unable to reach the agent.')
      }
      if (!controller.signal.aborted) timer = window.setTimeout(load, interval)
    }
    void load()
    return () => {
      controller.abort()
      window.clearTimeout(timer)
    }
  }, [path, ready, busy, view, selected, refresh, sample, showsAssignments])
  async function submit(command: AssignmentCommand | AgentMessage, observe?: ChatObserver) {
    if (busy || !ready) return false
    setBusy(true)
    setError('')
    try {
      const options = { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(command) }
      if ('text' in command) {
        const page = observe
          ? await requestChat(agent.key, command.requestId, options, observe)
          : await request<AgentChat>(path + '/chat', options)
        if (!page.turns.some((turn) => turn.requestId === command.requestId))
          throw new Error('No reply was confirmed. Check the conversation before retrying.')
        setChat((current) => latest(current, page))
        if (view === 'Work' && page.selected?.id === selected) setReport(page)
      } else {
        const data = await request<AssignmentReport>(path + '/assignments', options)
        if (!data.selected) throw new Error('No change was confirmed. Refresh Work before retrying.')
        if (data.selected.invitations && data.selected.steeringRevision) selectSample(data.selected.steeringRevision)
        else selectSample('')
        setReport(data)
        setChat(
          (current) =>
            current && {
              ...current,
              items: data.items,
              selected: current.selected?.id === data.selected?.id ? data.selected : current.selected,
            },
        )
      }
      setLoadError('')
      onRequestsChanged?.()
      return true
    } catch (e) {
      setError(e instanceof Error ? e.message : 'The agent did not confirm your request.')
      return false
    } finally {
      setBusy(false)
    }
  }
  async function earlier(before: string) {
    try {
      setError('')
      const page = await request<AgentChat>(path + '/chat?before=' + encodeURIComponent(before))
      setChat((current) =>
        current?.before === before
          ? { ...current, turns: [...page.turns, ...current.turns], before: page.before }
          : current,
      )
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not load previous messages. Try again.')
    }
  }
  const disabled = busy || !ready || !!loadError
  const limitNotice = (item: AssignmentSummary, title?: string) => (
    <AssignmentLimit key={'limit-' + item.id} agent={agent.key} navigate={navigate} item={item} title={title} />
  )
  const guest = !('registration' in agent)
  const webAccess = !photoReport?.preview && active?.status === 'waiting' && asksForWebAccess(active.summary)
  const choosing =
    (!photoReport?.preview && active?.status === 'review') ||
    (!photoReport?.preview && active?.status === 'waiting' && !webAccess && asksForProductChoices(active.summary)) ||
    (!!photoReport?.preview && asksForProductChoices(active?.preview?.question ?? ''))
  const compact =
    !!products && !choosing && !webAccess && active?.status !== 'approved' && active?.status !== 'completed'
  const review = active && (
    <Review key={active.id} item={active} submit={submit} busy={disabled} compact={compact} readOnly={guest} />
  )
  const lastPicture = chat?.turns.findLast((turn) => turn.image?.status === 'ready')
  const image = lastPicture?.image
    ? { requestId: lastPicture.requestId, title: lastPicture.image.title }
    : chat?.latestImage
  const content = (
    <section
      className="sky-assignments"
      aria-label={view + ' with ' + agent.name}
      data-view={view}
      hidden={!showsAssignments || !ready}
    >
      {loadError && (
        <div role="alert">
          {loadError} <Button onClick={() => refreshNow((n) => n + 1)}>Refresh</Button>
        </div>
      )}
      {view === 'Heartbeat' && ready && report?.items.map((item) => limitNotice(item, item.title))}
      {!guest && view === 'Heartbeat' && ready && (
        <AgentHeartbeat
          key={agent.registration}
          agent={agent}
          navigate={navigate}
          notebook={notebook}
          items={report?.items}
        />
      )}
      {view === 'Chat' && !chat && !loadError && <p role="status">Opening chat…</p>}
      {chat && (
        <Conversation
          name={agent.name}
          role={agent.role}
          notebook={notebook}
          share={() => navigate(sharing() + '?agent=' + encodeURIComponent(agent.key))}
          chat={chat}
          visible={view === 'Chat' && ready}
          disabled={disabled}
          send={submit}
          earlier={earlier}
          workHref={workHref}
          open={open}
          onNavigate={navigate}
        >
          {view === 'Chat' && chat.selected && (
            <>
              {limitNotice(chat.selected)}
              <Review
                key={chat.selected.id}
                item={chat.selected}
                workHref={workHref}
                openWork={open}
                submit={submit}
                busy={disabled}
              />
            </>
          )}
        </Conversation>
      )}
      {!guest && view === 'Work' && !selected && (report?.initiative || report?.heartbeat) && (
        <p role="status">
          {report.initiative}{' '}
          <a
            href={agentHref(agent.key, 'heartbeat')}
            onClick={(event) => inPlace(event, () => navigate(agentHref(agent.key, 'heartbeat')))}
          >
            Open Heartbeat
          </a>
        </p>
      )}
      {view === 'Work' &&
        (selected ? (
          <>
            <a
              className="sky-agent-back"
              href={agentHref(agent.key, 'work')}
              onClick={(event) => inPlace(event, () => navigate(agentHref(agent.key, 'work')))}
            >
              ‹ All work
            </a>
            {!guest && (
              <PublishedApps
                agent={agent.key}
                target={active?.status === 'waiting' ? active.requestApp : active?.preview?.app}
                apps={active?.apps}
                navigate={navigate}
              />
            )}
            {active && limitNotice(active)}
            {!guest && active?.invitations && (
              <div className="sky-agent-buttons">
                <select
                  aria-label="Work updates"
                  style={{ minWidth: 0, maxWidth: '100%' }}
                  disabled={disabled}
                  value={active.steeringRevision ?? 'final'}
                  onChange={(e) => selectSample(e.currentTarget.value)}
                >
                  {active.invitations.map(({ revision, summary }, i) => (
                    <option key={revision} value={revision}>
                      Update {active.invitations!.length - i} · {summary}
                    </option>
                  ))}
                  {!!active.draft && <option value="final">Full report</option>}
                </select>
                {active.preview && active.steeringRevision && (
                  <Button
                    variant="subtle"
                    disabled={disabled}
                    onClick={() =>
                      void submit({ action: 'dismiss', id: active.id, revision: active.steeringRevision! })
                    }
                  >
                    {active.preview.question ? 'Dismiss feedback request' : 'Dismiss update'}
                  </Button>
                )}
              </div>
            )}
            {active && showInteractiveView && activeView ? (
              <>
                <Status item={active} />
                <ViewFrame
                  key={`${active.id}:${activeView.revision}`}
                  endpoint={`/agents/_api/${encodeURIComponent(agent.key)}/assignments/view?id=${encodeURIComponent(active.id)}&revision=${encodeURIComponent(activeView.revision)}`}
                  title={activeView.view.title ?? active.title}
                  onAnswerChange={setViewAnswer}
                  onUnavailable={() => setViewFailed(true)}
                />
                {viewAnswer && (
                  <div className="sky-agent-buttons" style={{ marginTop: 12 }}>
                    <Button
                      variant="primary"
                      disabled={disabled || viewAnswer.ready === false}
                      onClick={() => {
                        if (activeView.preview) {
                          void submit({
                            requestId: crypto.randomUUID(),
                            text: viewAnswer.text,
                            replyTo: { id: active.id, revision: activeView.revision },
                            asFeedback: true,
                            viewAnswer: active.acceptsViewAnswer,
                          }).then((ok) => {
                            if (ok) setViewAnswer(null)
                          })
                        } else {
                          void submit({
                            action: 'revise',
                            id: active.id,
                            revision: active.revision,
                            feedback: viewAnswer.text,
                            viewAnswer: active.acceptsViewAnswer,
                          }).then((ok) => {
                            if (ok) setViewAnswer(null)
                          })
                        }
                      }}
                    >
                      {viewAnswer.label ?? 'Send choices'}
                    </Button>
                  </div>
                )}
                <details className="sky-product-report">
                  <summary>Full report and assignment details</summary>
                  {review}
                </details>
              </>
            ) : !guest && active && products ? (
              <>
                <Status item={active} />
                {photoReport?.preview && choosing && (
                  <AgentMarkdown className="sky-product-progress" text={active.summary} />
                )}
                <ProductReview
                  key={photoReport?.revision}
                  agent={agent}
                  item={active}
                  products={products}
                  canChoose={choosing}
                  webAccess={webAccess}
                  busy={disabled}
                  submit={submit}
                  onTitle={setProductTitle}
                />
                {compact ? (
                  review
                ) : (
                  <details className="sky-product-report">
                    <summary>
                      {active.status === 'review'
                        ? 'Review and approve the full draft'
                        : webAccess
                          ? 'View the request, reply or read the full report'
                          : 'Full report and assignment details'}
                    </summary>
                    {review}
                  </details>
                )}
              </>
            ) : (
              (review ?? (!loadError && <p role="status">Loading assignment…</p>))
            )}
          </>
        ) : !report ? (
          !loadError && <p role="status">Loading work…</p>
        ) : !report.items.length && guest ? (
          <p>Assignments appear here when Heartbeat starts work or the owner sends a task.</p>
        ) : !report.items.length ? (
          <p>
            Give {agent.name} a task in{' '}
            <a
              className="sky-agent-back"
              href={agentHref(agent.key)}
              onClick={(event) => inPlace(event, () => navigate(agentHref(agent.key)))}
            >
              Chat
            </a>{' '}
            or review the role in{' '}
            <a
              className="sky-agent-back"
              href={agentSettingsHref(agent.key, 'identity')}
              onClick={(event) => inPlace(event, () => navigate(agentSettingsHref(agent.key, 'identity')))}
            >
              Settings
            </a>
            . Assignments and drafts will appear here.
          </p>
        ) : (
          report.items
            .toSorted((a, b) => Number(!!b.scheduleNote) - Number(!!a.scheduleNote))
            .map((item) => {
              const href = workHref(item.id)
              return (
                <div key={item.id}>
                  <a
                    className="sky-assignment-row"
                    href={href}
                    onClick={(event) => inPlace(event, () => open(item.id))}
                  >
                    <span>
                      <strong>{item.title}</strong>
                      {item.due && <small>Due {item.due}</small>}
                      <span>{plainText(lexInline(item.summary))}</span>
                    </span>
                    <Status item={item} />
                  </a>
                  {limitNotice(item)}
                </div>
              )
            })
        ))}
      {error && <div role="alert">{error}</div>}
    </section>
  )
  if (guest)
    return (
      <main className="sky-main">
        <div className="sky-scroll sky-agents">
          <div className="sky-agents-inner">
            <h1>Work</h1>
            {content}
          </div>
        </div>
      </main>
    )
  return (
    <>
      <nav className="sky-agent-tabs" aria-label={agent.name}>
        {(Object.keys(agentTabs) as AgentTab[]).map((slug) => {
          const tab = agentTabs[slug]
          const href = agentHref(agent.key, slug)
          return (
            <a
              key={tab}
              href={href}
              aria-label={tab}
              aria-description={
                tab === 'Needs You' && requestCount
                  ? requestCount + (requestCount === 1 ? ' pending request' : ' pending requests')
                  : undefined
              }
              aria-current={tab === view ? 'page' : undefined}
              onClick={(event) => inPlace(event, () => navigate(href))}
            >
              {tab}
              {tab === 'Needs You' && requestCount ? (
                <span className="sky-agent-request-count" title="Requests for you">
                  {requestCount}
                </span>
              ) : null}
            </a>
          )
        })}
        {ready && view === 'Chat' && image && (
          <ImagePreview
            className="sky-agent-latest-image"
            picture={chatPicture(agent.key, image.requestId, image.title)}
          >
            Latest image
          </ImagePreview>
        )}
      </nav>
      {(view !== 'Work' || selected) && (
        <HarnessNotice agent={agent} navigate={view === 'Activity' ? undefined : navigate} />
      )}
      {children}
      {(view === 'Work' || view === 'Activity') && !selected && (
        <BrokerPanel
          key={agent.registration + view}
          agent={agent}
          view={view}
          navigate={navigate}
          onReviewed={onRequestsChanged}
        />
      )}
      {content}
    </>
  )
}
