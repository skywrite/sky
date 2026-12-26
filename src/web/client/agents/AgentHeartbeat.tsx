import { Button, NativeSelect, Textarea, TextInput } from '@mantine/core'
import { useEffect, useState } from 'react'
import type { AssignmentSummary } from '#lib/agents/assignments.ts'
import type {
  CheckSchedule,
  HeartbeatCheck,
  HeartbeatCommandRequest,
  HeartbeatReport,
} from '#lib/agents/heartbeatReport.ts'
import type { AgentSummary } from '#lib/agents/types.ts'
import { ZonedDateTime } from '#universal/dates/nbdt/mod.ts'
import { automationDetailHref, automationsHref } from '../automations/routes.ts'
import { lexInline, plainText } from '../editor/wysiwyg/lexer.ts'
import { inPlace } from '../shell/inPlace.ts'
import { request } from './request.ts'
import { agentSettingsHref, agentWorkHref } from './routes.ts'
import './AgentHeartbeat.css'

type Job = NonNullable<HeartbeatReport['heartbeat']>
type Save = Extract<HeartbeatCommandRequest, { action: 'save' }>
const units = { m: 'minutes', h: 'hours', d: 'days' }
const interval = /^every ([1-9]\d{0,4})([mhd])$/
const daily = /^([01]\d|2[0-3]):[0-5]\d$/
const outcomes = { acted: 'Took action', nothing: 'No action', failed: 'Failed' }

function local(utc: string) {
  try {
    const now = ZonedDateTime.now()
    const time = new ZonedDateTime(utc, 'UTC').inTimeZone(now.timezone).normalize()
    return time.date === now.date ? time.time : time.date + ' ' + time.time
  } catch {
    return utc + ' UTC'
  }
}

function cadence(job: CheckSchedule) {
  const match = interval.exec(job.trigger)
  if (match) {
    const unit = units[match[2] as keyof typeof units]
    return match[1] === '1' ? 'Every ' + unit.slice(0, -1) : 'Every ' + match[1] + ' ' + unit
  }
  const time = daily.test(job.trigger) ? 'Daily at ' + job.trigger : job.trigger
  return job.frame === 'elapsed' ? time : time + ' · ' + (job.frame === 'local' ? 'agent time' : job.frame)
}

function next(job: CheckSchedule) {
  if (job.state === 'paused') return 'Paused'
  if (job.state === 'expired') return 'Ended'
  if (job.due) return 'Due now'
  return job.nextUTC ? local(job.nextUTC) : 'See schedule'
}

function History({ runs }: { runs: HeartbeatCheck[] }) {
  const [picked, setPicked] = useState<string>()
  const check = runs.find((r) => r.utc === picked) ?? runs[0]
  if (!check) return <p>No scheduled checks recorded yet.</p>
  const index = runs.indexOf(check)
  const count = (outcome: HeartbeatCheck['outcome']) => runs.filter((r) => r.outcome === outcome).length
  return (
    <section className="sky-heartbeat-history" aria-label="Scheduled checks">
      <header>
        <h3>{runs.length === 1 ? 'Last Check' : 'Last ' + runs.length + ' Checks'}</h3>
        <div className="sky-heartbeat-legend">
          <span data-outcome="acted">{count('acted')} acted</span>
          <span data-outcome="nothing">{count('nothing')} quiet</span>
          <span data-outcome="failed">{count('failed')} failed</span>
        </div>
      </header>
      <div
        className="sky-heartbeat-chart"
        role="group"
        aria-label="Select a check"
        onKeyDown={(e) => {
          if (!(e.target instanceof HTMLButtonElement)) return
          const button =
            e.key === 'ArrowLeft'
              ? e.target.previousElementSibling
              : e.key === 'ArrowRight'
                ? e.target.nextElementSibling
                : null
          if (button instanceof HTMLButtonElement) {
            e.preventDefault()
            button.focus()
            button.click()
          }
        }}
      >
        {runs.toReversed().map((run) => {
          const label = local(run.utc) + ' · ' + outcomes[run.outcome]
          return (
            <button
              key={run.utc}
              type="button"
              data-outcome={run.outcome}
              aria-label={label}
              title={label}
              aria-pressed={check === run}
              tabIndex={check === run ? 0 : -1}
              onClick={() => setPicked(runs[0] === run ? undefined : run.utc)}
            />
          )
        })}
      </div>
      <div className="sky-heartbeat-result" aria-live="polite">
        <strong>
          {check === runs[0] ? 'Latest' : 'Selected'} · {local(check.utc)}
        </strong>
        <div className="sky-heartbeat-browse">
          <Button
            variant="subtle"
            size="compact-sm"
            disabled={index === runs.length - 1}
            onClick={() => setPicked(runs[index + 1]?.utc)}
          >
            Earlier
          </Button>
          <Button
            variant="subtle"
            size="compact-sm"
            disabled={index === 0}
            onClick={() => setPicked(index === 1 ? undefined : runs[index - 1]?.utc)}
          >
            Later
          </Button>
        </div>
        <span data-outcome={check.outcome}>{check.message || outcomes[check.outcome]}</span>
      </div>
    </section>
  )
}

function Configure({
  job,
  busy,
  save,
  cancel,
}: {
  job: Job
  busy: boolean
  save: (input: Save) => void
  cancel: () => void
}) {
  const match = interval.exec(job.trigger)
  const at = daily.test(job.trigger)
  const [mode, setMode] = useState(match ? 'every' : at ? 'daily' : 'keep')
  const [amount, setAmount] = useState(match?.[1] ?? '5')
  const [unit, setUnit] = useState(match?.[2] ?? 'm')
  const [time, setTime] = useState(at ? job.trigger : '09:00')
  const [brief, setBrief] = useState(job.brief)
  const schedule: Save['schedule'] =
    mode === 'every'
      ? { kind: 'every', interval: amount + unit }
      : mode === 'daily'
        ? { kind: 'daily', time }
        : undefined
  const unchanged = mode === 'keep' || (mode === 'every' ? 'every ' + amount + unit : time) === job.trigger
  return (
    <form
      className="sky-heartbeat-editor"
      onSubmit={(e) => {
        e.preventDefault()
        if (job.revision && !busy)
          save({
            name: job.name,
            revision: job.revision,
            action: 'save',
            brief,
            schedule: unchanged ? undefined : schedule,
          })
      }}
    >
      <div className="sky-heartbeat-fields">
        <NativeSelect
          label="Schedule"
          value={mode}
          disabled={busy}
          onChange={(e) => setMode(e.currentTarget.value)}
          data={[
            ...(!match && !at ? [{ value: 'keep', label: 'Keep current schedule' }] : []),
            { value: 'every', label: 'Regular interval' },
            { value: 'daily', label: 'Once a day' },
          ]}
        />
        {mode === 'every' && (
          <>
            <TextInput
              label="Every"
              type="number"
              min={1}
              max={99999}
              required
              value={amount}
              disabled={busy}
              onChange={(e) => setAmount(e.currentTarget.value)}
            />
            <NativeSelect
              label="Unit"
              value={unit}
              disabled={busy}
              onChange={(e) => setUnit(e.currentTarget.value)}
              data={Object.entries(units).map(([value, label]) => ({ value, label }))}
            />
          </>
        )}
        {mode === 'daily' && (
          <TextInput
            type="time"
            label={['local', 'elapsed'].includes(job.frame) ? 'Agent time' : job.frame}
            required
            value={time}
            disabled={busy}
            onChange={(e) => setTime(e.currentTarget.value)}
          />
        )}
      </div>
      <p>
        {mode === 'every'
          ? 'Checks for changes and upcoming duties. A shorter interval won’t speed up work already in Projects.'
          : mode === 'daily'
            ? 'Reviews responsibilities each day at the selected time.'
            : cadence(job)}
      </p>
      <Textarea
        label="Instructions"
        autosize
        minRows={4}
        maxRows={12}
        maxLength={8000}
        error={brief.length > 8000 ? 'Shorten these instructions to 8,000 characters or fewer.' : undefined}
        value={brief}
        disabled={busy}
        onChange={(e) => setBrief(e.currentTarget.value)}
      />
      <div className="sky-agent-buttons">
        <Button
          type="submit"
          variant="primary"
          loading={busy}
          disabled={!brief.trim() || brief.length > 8000 || (unchanged && brief.trim() === job.brief.trim())}
        >
          Save changes
        </Button>
        <Button disabled={busy} onClick={cancel}>
          Cancel
        </Button>
        {job.state === 'paused' && <span>Heartbeat will stay paused.</span>}
      </div>
    </form>
  )
}

interface Props {
  agent: AgentSummary
  navigate: (path: string) => void
  notebook?: string
  items?: AssignmentSummary[]
}

export function AgentHeartbeat({ agent, navigate, notebook, items }: Props) {
  const path = '/' + encodeURIComponent(agent.key) + '/heartbeat'
  const [report, setReport] = useState<HeartbeatReport>()
  const [editing, setEditing] = useState<Job>()
  const [busy, setBusy] = useState<HeartbeatCommandRequest['action']>()
  const [error, setError] = useState('')
  const [loadError, setLoadError] = useState('')
  const [notice, setNotice] = useState('')
  const [refresh, setRefresh] = useState(0)
  useEffect(() => {
    if (busy || editing) return
    const controller = new AbortController()
    let timer: number
    async function load() {
      try {
        const data = await request<HeartbeatReport>(path, { signal: controller.signal })
        if (controller.signal.aborted) return
        setReport(data)
        setLoadError('')
      } catch (e) {
        if (controller.signal.aborted) return
        setLoadError(e instanceof Error ? e.message : 'Could not load Heartbeat.')
      }
      timer = window.setTimeout(load, 20000)
    }
    void load()
    return () => {
      controller.abort()
      window.clearTimeout(timer)
    }
  }, [path, refresh, busy, editing])

  async function submit(input: HeartbeatCommandRequest) {
    if (busy) return
    setBusy(input.action)
    setNotice('')
    setError('')
    try {
      const data = await request<HeartbeatReport>(path, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(input),
      })
      setReport(data)
      setEditing(undefined)
      setLoadError('')
      const run = data.manual
      if (run) {
        const result = 'Manual check · ' + (run.message || outcomes[run.outcome])
        if (run.outcome === 'failed') setError(result)
        else setNotice(result)
      } else if (input.action === 'save') setNotice('Heartbeat settings saved.')
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not confirm the Heartbeat change.')
    } finally {
      setBusy(undefined)
    }
  }

  const job = report?.heartbeat
  const planning = report?.planning
  const projects = report?.projects
  const limit = planning && (planning.checks >= planning.checkLimit || planning.starts >= planning.startLimit)
  const link = (href: string, label: string) => (
    <a href={href} onClick={(e) => inPlace(e, () => navigate(href))}>
      {label}
    </a>
  )
  const automation = notebook && new URL(job ? automationDetailHref(job.name) : automationsHref(), notebook).href
  const refetch = () => {
    setError('')
    setRefresh((n) => n + 1)
  }
  const waiting = items?.find(
    (item) => item.status === 'waiting' || item.status === 'failed' || item.status === 'paused',
  )
  const reason = waiting && plainText(lexInline(waiting.summary)).trim()
  const latest = projects?.runs[0]
  const writable =
    job?.revision && job.state !== 'expired' && !loadError ? { name: job.name, revision: job.revision } : undefined

  return (
    <div className="sky-heartbeat">
      {loadError && (
        <div role="alert">
          {loadError} <Button onClick={refetch}>Refresh</Button>
        </div>
      )}
      {!report && !loadError && <p role="status">Loading Heartbeat…</p>}
      {report?.warning && <p role="alert">{report.warning}</p>}
      {report && !job && (
        <section>
          <h2>Heartbeat isn’t set up</h2>
          <p>
            To enable checks, create an automation that runs <code>agent:heartbeat</code> in {agent.name}’s notebook.
          </p>
          {automation && (
            <a href={automation} target="_blank" rel="noopener noreferrer">
              Open Automations
            </a>
          )}
        </section>
      )}
      {job && (
        <>
          <header className="sky-heartbeat-heading">
            <div>
              <div className="sky-heartbeat-state" data-state={job.state}>
                {job.state === 'active' ? 'Active' : job.state === 'paused' ? 'Paused' : 'Ended'}
                {job.until && ' · Through ' + job.until}
              </div>
              <h2>{cadence(job)}</h2>
              <div className="sky-heartbeat-times">
                <span>
                  Last check <strong>{job.runs[0] ? local(job.runs[0].utc) : 'None yet'}</strong>
                </span>
                <span>
                  Next check <strong>{next(job)}</strong>
                </span>
              </div>
            </div>
            {!editing &&
              (writable ? (
                <div className="sky-agent-buttons">
                  <Button
                    disabled={!!busy}
                    loading={busy === 'run'}
                    onClick={() => void submit({ ...writable, action: 'run' })}
                  >
                    Run now
                  </Button>
                  <Button
                    disabled={!!busy}
                    loading={busy === 'status'}
                    onClick={() =>
                      void submit({
                        ...writable,
                        action: 'status',
                        status: job.state === 'paused' ? 'active' : 'paused',
                      })
                    }
                  >
                    {job.state === 'paused' ? 'Resume' : 'Pause'}
                  </Button>
                  <Button
                    variant="primary"
                    disabled={!!busy}
                    onClick={() => {
                      setError('')
                      setNotice('')
                      setEditing(job)
                    }}
                  >
                    Configure
                  </Button>
                </div>
              ) : (
                automation && (
                  <Button component="a" variant="primary" href={automation} target="_blank" rel="noopener noreferrer">
                    Configure in Automations
                  </Button>
                )
              ))}
          </header>
          {editing && (
            <Configure
              job={editing}
              busy={!!busy}
              save={(input) => void submit(input)}
              cancel={() => {
                setEditing(undefined)
                refetch()
              }}
            />
          )}
          {error && (
            <div role="alert">
              {error} {!editing && <Button onClick={refetch}>Refresh</Button>}
            </div>
          )}
          {notice && <p role="status">{notice}</p>}
          {busy === 'run' && <p role="status">Checking now. The regular schedule stays the same.</p>}
          {job.state === 'expired' && <p>Change the end date in Automations to resume scheduled checks.</p>}
          {job.grouped && <p>This schedule runs several commands together. Manage them together in Automations.</p>}
          {report.legacy && (
            <p>
              To configure Heartbeat here, update {agent.name} in{' '}
              {link(agentSettingsHref(agent.key, 'software'), 'Software & Updates')}.
            </p>
          )}
          <History key={job.name} runs={job.runs} />
          {planning && (
            <section className="sky-heartbeat-planning">
              <header>
                <h3>New Work</h3>
                {link(agentSettingsHref(agent.key, 'identity'), 'Identity & Brief')}
              </header>
              <p>
                {!planning.initiative
                  ? 'Waits for your request.'
                  : limit
                    ? 'Daily limit reached. New work can start again tomorrow.'
                    : planning.checkFirst
                      ? 'Asks before starting new work.'
                      : 'Starts work within the brief.'}
                {planning.initiative && planning.monitorFolders && ' Checks linked folders.'}
              </p>
              {planning.initiative && (
                <div className="sky-heartbeat-limits">
                  <span>
                    Reviews today{' '}
                    <strong>
                      {planning.checks} / {planning.checkLimit}
                    </strong>
                  </span>
                  <span>
                    Starts today{' '}
                    <strong>
                      {planning.starts} / {planning.startLimit}
                    </strong>
                  </span>
                  {link(agentSettingsHref(agent.key, 'machine'), 'Work limits')}
                </div>
              )}
              {planning.lastReview && planning.lastReview.summary !== job.runs[0]?.message && (
                <p>
                  Last review · {local(planning.lastReview.utc)} · {planning.lastReview.summary}
                </p>
              )}
              {planning.retryUTC ? (
                <p>Retry from {local(planning.retryUTC)}</p>
              ) : (
                planning.nextDutyUTC && <p>Next duty · {local(planning.nextDutyUTC)}</p>
              )}
            </section>
          )}
          <section className="sky-heartbeat-projects">
            <header>
              <h3>Existing Work</h3>
              {link(agentWorkHref(agent.key), 'View work')}
            </header>
            <p>Projects checks existing assignments separately from Heartbeat.</p>
            {projects ? (
              <div className="sky-heartbeat-times">
                <span>{cadence(projects)}</span>
                {latest && (
                  <span>
                    Last check <strong>{local(latest.utc)}</strong>
                  </span>
                )}
                <span>
                  Next check <strong>{next(projects)}</strong>
                </span>
              </div>
            ) : (
              <p>No Projects schedule found.</p>
            )}
            {latest && <p data-outcome={latest.outcome}>{latest.message || outcomes[latest.outcome]}</p>}
            {waiting && (
              <div className="sky-heartbeat-blocked">
                <p>
                  {waiting.status === 'waiting'
                    ? 'Needs input'
                    : waiting.status === 'paused'
                      ? 'Paused'
                      : 'Needs attention'}{' '}
                  · {link(agentWorkHref(agent.key, waiting.id), waiting.title)}
                </p>
                {reason && <p>{reason}</p>}
              </div>
            )}
          </section>
          {!editing && (
            <details>
              <summary>Heartbeat Instructions</summary>
              <p>{job.brief || 'No instructions saved.'}</p>
              {automation && (
                <a href={automation} target="_blank" rel="noopener noreferrer">
                  Open in Automations
                </a>
              )}
            </details>
          )}
        </>
      )}
    </div>
  )
}
