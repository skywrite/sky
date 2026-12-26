import { Button, NativeSelect, Textarea, TextInput } from '@mantine/core'
import { useEffect, useState } from 'react'
import type { AssignmentDetails, AssignmentReport } from '#lib/agents/assignments.ts'
import type { Activity, Workstream, WorkstreamRecord } from '#lib/workstreams/types.ts'
import { request as agentRequest } from '../agents/request.ts'
import { agentWorkHref, newAgentHref } from '../agents/routes.ts'
import { request, type Recipients, errorText, sharing } from '../collections/api.ts'
import { lexInline, plainText } from '../editor/wysiwyg/lexer.ts'
import { complete, useWorkstreamDetail } from './WorkstreamDetailContext.ts'

type Member = NonNullable<Workstream['team']>[number]
type Task = NonNullable<Activity['agentTask']>
type Patch = (work: WorkstreamRecord, patch: Partial<Workstream>) => Promise<WorkstreamRecord>
const roles = [
  { value: 'lead', label: 'Lead' },
  { value: 'contributor', label: 'Contributor' },
  { value: 'reviewer', label: 'Reviewer' },
]

export function TeamTab({ patch }: { patch: Patch }) {
  const { item, busy, act, navigate, openEditor, showView, activityActions } = useWorkstreamDetail()
  const [registered, set] = useState<Recipients>()
  const [issue, fail] = useState('')
  const [attempt, retry] = useState(0)
  const [key, select] = useState('')
  const [role, selectRole] = useState<Member['role']>('contributor')
  const team = item.team ?? []
  const agent = registered?.agents.find((a) => a.key === key)
  const remaining = registered?.agents.filter((a) => !team.some((m) => m.key === a.key)) ?? []
  useEffect(() => {
    const controller = new AbortController()
    void request<Recipients>('recipients', undefined, controller.signal)
      .then((report) => {
        if (!controller.signal.aborted) {
          set(report)
          fail('')
        }
      })
      .catch((e) => {
        if (!controller.signal.aborted) fail(errorText(e))
      })
    return () => controller.abort()
  }, [attempt])
  const update = (members: Member[]) =>
    void act(async () => {
      await patch(item, { team: members })
      select('')
      selectRole('contributor')
    })
  const options = (current?: Member) =>
    roles.filter((r) => r.value !== 'lead' || !team.some((m) => m !== current && m.role === 'lead'))
  const actions = item.activities.filter((a) => !a.subworkstreamId && a.kind === 'action' && !complete(a))
  return (
    <>
      <section className="sky-workstream-section">
        <div className="sky-workstream-section-head">
          <h3>People &amp; Sky</h3>
          <Button onClick={() => openEditor('details')}>Edit people</Button>
        </div>
        {item.stakeholders.map((p) => (
          <p key={p.id}>
            {p.name} {p.role && ' · ' + p.role}
          </p>
        ))}
        <div className="skc-pair">
          <span>
            Sky · {item.sky.mode === 'off' ? 'On request' : item.sky.mode === 'drive' ? 'Driving work' : 'Assisting'}
          </span>
          <Button onClick={() => openEditor('sky')}>Responsibility</Button>
        </div>
      </section>
      <section className="sky-workstream-section">
        <h3>Agents</h3>
        <p className="sky-workstream-hint">
          Roles describe who helps. Assign a specific action below when you want to send a brief. Document access is
          separate.
        </p>
        {team.map((m) => (
          <div className="sky-project-member" key={m.key}>
            <strong>{m.name}</strong>
            <NativeSelect
              aria-label={'Role for ' + m.name}
              value={m.role}
              data={options(m)}
              disabled={busy}
              onChange={(e) =>
                update(team.map((t) => (t === m ? { ...t, role: e.target.value as Member['role'] } : t)))
              }
            />
            <Button onClick={() => navigate(sharing() + '?agent=' + encodeURIComponent(m.key))}>Review access</Button>
            <Button disabled={busy} onClick={() => update(team.filter((t) => t !== m))}>
              Remove
            </Button>
          </div>
        ))}
        {!!team.length && (
          <p className="sky-workstream-hint">Removing a role leaves existing assignments and access in place.</p>
        )}
        {remaining.length > 0 && (
          <div className="sky-project-member">
            <NativeSelect
              aria-label="Choose agent"
              data={[{ value: '', label: 'Choose agent' }, ...remaining.map((a) => ({ value: a.key, label: a.name }))]}
              value={key}
              onChange={(e) => select(e.target.value)}
            />
            <NativeSelect
              aria-label="Project role"
              value={role}
              data={options()}
              onChange={(e) => selectRole(e.target.value as Member['role'])}
            />
            <Button
              disabled={busy || !agent}
              onClick={() => agent && update([...team, { key: agent.key, name: agent.name, role }])}
            >
              Add to team
            </Button>
          </div>
        )}
        {issue && (
          <p role="alert">
            {issue} <Button onClick={() => retry((n) => n + 1)}>Retry</Button>
          </p>
        )}
        {registered && !registered.agents.length && (
          <Button onClick={() => navigate(newAgentHref())}>Create an agent</Button>
        )}
        {!registered && !issue && <p>Looking up agents…</p>}
      </section>
      <section className="sky-workstream-section">
        <div className="sky-workstream-section-head">
          <h3>Assignments</h3>
          <Button onClick={() => showView('work')}>All work</Button>
        </div>
        {!actions.length && (
          <p className="sky-workstream-hint">Add an action in Work to give someone a specific result to deliver.</p>
        )}
        {actions.map((a) => (
          <div className="sky-project-assignment" key={a.id}>
            <div className="skc-pair">
              <strong>{a.title}</strong>
              <Button disabled={busy} onClick={() => activityActions.edit(a)}>
                {a.executor === 'sky' ? 'Sky' : a.person || 'You'} · Edit
              </Button>
            </div>
            <Assignment
              activity={a}
              patch={patch}
              team={team.filter((m) => registered?.agents.some((r) => r.key === m.key))}
            />
          </div>
        ))}
      </section>
    </>
  )
}

const delegatedStatusLabels: Record<AssignmentDetails['status'], string> = {
  queued: 'Queued',
  working: 'Working',
  waiting: 'Needs input',
  review: 'Ready for review',
  completed: 'Completed',
  approved: 'Approved',
  canceled: 'Canceled',
  paused: 'Paused',
  failed: 'Needs attention',
}

function DelegatedAssignment({
  task,
  navigate,
}: {
  task: Task & { workId: string }
  navigate: (path: string) => void
}) {
  const [details, setDetails] = useState<AssignmentDetails | null>(null)
  const [offline, setOffline] = useState(false)
  useEffect(() => {
    const controller = new AbortController()
    let timer: number
    async function load() {
      try {
        const report = await agentRequest<AssignmentReport>(
          '/' + encodeURIComponent(task.key) + '/assignments?id=' + encodeURIComponent(task.workId),
          { signal: controller.signal },
        )
        if (controller.signal.aborted) return
        setDetails(report.selected ?? null)
        setOffline(!report.selected)
      } catch {
        if (!controller.signal.aborted) {
          setDetails(null)
          setOffline(true)
        }
      }
      if (!controller.signal.aborted) timer = window.setTimeout(load, 15000)
    }
    void load()
    return () => {
      controller.abort()
      window.clearTimeout(timer)
    }
  }, [task.key, task.workId])

  const statusLabel = details
    ? details.status === 'queued' && details.resumeAt
      ? 'In progress'
      : details.status === 'waiting' && details.awaitingGoAhead
        ? 'Needs approach approval'
        : delegatedStatusLabels[details.status]
    : offline
      ? 'Offline'
      : 'Checking status…'

  return (
    <div style={{ marginTop: 8 }}>
      <div className="skc-pair">
        <span className="sky-assignment-state" data-state={details?.status ?? (offline ? 'paused' : 'queued')}>
          {task.name} · {statusLabel}
        </span>
        <Button onClick={() => navigate(agentWorkHref(task.key, task.workId))}>Review {task.name}’s work ↗</Button>
      </div>
      {details?.summary && <p className="sky-workstream-hint">{plainText(lexInline(details.summary))}</p>}
      {offline && (
        <p className="sky-workstream-hint">
          {task.name} is offline or unreachable. Start the agent to view live progress.
        </p>
      )}
    </div>
  )
}

function Assignment({ activity, patch, team }: { activity: Activity; patch: Patch; team: Member[] }) {
  const { item, busy, navigate, act } = useWorkstreamDetail()
  const task = activity.agentTask
  const [draft, edit] = useState<Task>()
  const review = task ?? draft
  if (task?.workId) return <DelegatedAssignment task={{ ...task, workId: task.workId }} navigate={navigate} />
  if (!review) {
    if (!team.length) return null
    if (activity.executor === 'sky' || activity.state !== 'ready')
      return (
        <p className="sky-workstream-hint">
          To assign this action, set it to Ready and choose a person as its owner first.
        </p>
      )
    return (
      <Button
        disabled={busy}
        onClick={() => {
          const member = team.find((m) => m.role === 'lead') ?? team[0]!
          edit({
            key: member.key,
            name: member.name,
            requestId: crypto.randomUUID(),
            title: activity.title.replace(/\s+/g, ' ').slice(0, 160),
            brief: (activity.outcome || activity.title).slice(0, 12000),
            due: activity.due,
          })
        }}
      >
        Assign to agent
      </Button>
    )
  }
  const send = () =>
    void act(async () => {
      const update = (work: WorkstreamRecord, next: Task) =>
        patch(work, {
          activities: work.activities.map((a) =>
            a.id !== activity.id
              ? a
              : {
                  ...a,
                  agentTask: next,
                  ...(next.workId
                    ? { state: 'waiting' as const, person: next.name, waitingFor: 'a result from ' + next.name }
                    : {}),
                },
          ),
        })
      // Durably reserve the request before delivery so even a lost response
      // followed by a page reload retries the same assignment.
      const saved = task ? item : await update(item, review)
      const { requestId, title, brief, due } = review
      const report = await agentRequest<AssignmentReport>('/' + review.key + '/assignments', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'assign', requestId, title, brief, due }),
      })
      if (!report.selected)
        throw new Error('No assignment was confirmed for ' + review.name + '. Retry this brief to check again.')
      await update(saved, { ...review, workId: report.selected.id })
      edit(undefined)
    })
  return (
    <div className="sky-workstream-edit">
      {task ? (
        <p>Delivery to {task.name} is unconfirmed. Retrying checks the same assignment.</p>
      ) : (
        <NativeSelect
          label="Agent"
          value={review.key}
          data={team.map((m) => ({ value: m.key, label: m.name }))}
          onChange={(e) => {
            const member = team.find((m) => m.key === e.target.value)
            if (member) edit({ ...review, key: member.key, name: member.name })
          }}
        />
      )}
      <TextInput
        label="Title to send"
        value={review.title}
        maxLength={160}
        disabled={busy || !!task}
        onChange={(e) => edit({ ...review, title: e.target.value })}
      />
      <Textarea
        label="Brief to send"
        value={review.brief}
        maxLength={12000}
        autosize
        minRows={3}
        disabled={busy || !!task}
        onChange={(e) => edit({ ...review, brief: e.target.value })}
      />
      <p>
        {review.name} receives this title and brief{review.due ? ' with a due date of ' + review.due : ''}. This grants
        no additional file access.
      </p>
      <div className="skc-actions">
        {!task && (
          <Button disabled={busy} onClick={() => edit(undefined)}>
            Cancel
          </Button>
        )}
        <Button
          variant="primary"
          disabled={busy || !review.title.trim() || !review.brief.trim() || !team.some((m) => m.key === review.key)}
          onClick={send}
        >
          {task ? 'Retry assignment' : 'Send assignment'}
        </Button>
      </div>
    </div>
  )
}
