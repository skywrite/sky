import { Button, Group } from '@mantine/core'
import { useEffect, useState } from 'react'
import type { OwnerCommand, Report } from '#lib/agents/broker/protocol.ts'
import { changeDetails, describeChange } from '#lib/agents/folders/protocol.ts'
import type { AgentSummary } from '#lib/agents/types.ts'
import { changeDetails as datasetDetails, mutationLabel } from '#lib/datasets/protocol.ts'
import { inPlace } from '../shell/inPlace.ts'
import { AgentActivity } from './AgentActivity.tsx'
import { request } from './request.ts'
import { agentHref } from './routes.ts'
import './BrokerPanel.css'

type WithoutRegistration<T> = T extends unknown ? Omit<T, 'registration'> : never
type Send = (command: WithoutRegistration<OwnerCommand>) => Promise<boolean>
type Props = { agent: AgentSummary; view: 'Work' | 'Activity'; navigate: (to: string) => void; onReviewed?: () => void }

const clock = new Intl.DateTimeFormat('sv-SE', {
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
})
const format = (at: number) => clock.format(at)

export function BrokerPanel(props: Props) {
  return props.view === 'Activity' ? (
    <AgentActivity agent={props.agent} navigate={props.navigate} />
  ) : (
    <BrokerApprovals {...props} />
  )
}

function BrokerApprovals({ agent, onReviewed, navigate }: Props) {
  const path = '/' + agent.key + '/broker'
  const [report, set] = useState<Report>()
  const [busy, saving] = useState(false)
  const [error, fail] = useState('')
  const [problem, warn] = useState('')
  const [notice, notify] = useState('')

  useEffect(() => {
    if (busy) return
    const controller = new AbortController()
    let timer: number
    async function refresh() {
      try {
        const data = await request<Report>(path, { signal: controller.signal })
        if (!controller.signal.aborted) {
          set(data)
          warn('')
        }
      } catch (e) {
        if (!controller.signal.aborted) warn((e as Error).message)
      }
      if (!controller.signal.aborted) timer = window.setTimeout(refresh, 10000)
    }
    void refresh()
    return () => {
      controller.abort()
      window.clearTimeout(timer)
    }
  }, [busy, path])

  const send: Send = async (command) => {
    saving(true)
    fail('')
    notify('')
    try {
      const next = await request<Report>(path, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...command, registration: agent.registration }),
      })
      set(next)
      onReviewed?.()
      notify(
        command.action === 'review'
          ? command.approve
            ? 'Action submitted. Check Activity for the provider result.'
            : 'Request declined.'
          : 'Saved.',
      )
      return true
    } catch (e) {
      fail((e as Error).message)
      return false
    } finally {
      saving(false)
    }
  }

  const activity = agentHref(agent.key, 'activity')
  const fallback = report?.fallback && (
    <aside className="sky-agent-info" role="status">
      <strong>{agent.name} switched from Codex to Pi</strong> · {format(report.fallback.at)}
      <p>
        {report.fallback.detail}{' '}
        <a href={activity} onClick={(event) => inPlace(event, () => navigate(activity))}>
          View Activity
        </a>
      </p>
    </aside>
  )
  if (!report?.pending.length && !error && !problem && !notice) return fallback ?? null

  const approvals = (
    <section className="sky-agent-info sky-broker" aria-label="Pending Approvals">
      {!!report?.pending.length && <h2>Pending Approvals</h2>}
      {(error || problem) && <p role="alert">{error || problem}</p>}
      {notice && <p role="status">{notice}</p>}
      {!report && !problem && <p>Loading pending approvals…</p>}
      {report?.pending.map(({ request: r, id, sender, at, folderScope, datasetBefore }) => (
        <article key={id}>
          <h3>
            {r.op === 'send'
              ? 'Send as ' + sender
              : r.op === 'dataset'
                ? mutationLabel[r.request.op]
                : 'folder' in r
                  ? describeChange(r)
                  : r.purpose === 'signup'
                    ? 'Create account'
                    : 'Publish form'}
          </h3>
          <p>
            {format(at)} · {r.op === 'send' ? r.target : r.op === 'submit' ? r.destination : sender}
          </p>
          {folderScope && <p>{folderScope}</p>}
          {r.op === 'send' ? (
            <>
              {r.replyTo && <p>Reply to {r.replyTo}</p>}
              {r.subject && <strong>{r.subject}</strong>}
              <div className="sky-broker-text">{r.text}</div>
            </>
          ) : r.op === 'dataset' ? (
            <div className="sky-broker-text">{datasetDetails(r.request, datasetBefore)}</div>
          ) : 'folder' in r ? (
            <div className="sky-broker-text">{changeDetails(r)}</div>
          ) : (
            <>
              <p>
                {r.url} · form {r.form}
              </p>
              {r.fields.map((field, i) => (
                <p key={i}>
                  {field.name} · {field.value}
                </p>
              ))}
            </>
          )}
          <Group>
            <Button variant="primary" disabled={busy} onClick={() => send({ action: 'review', id, approve: true })}>
              {r.op === 'send'
                ? 'Approve and send'
                : r.op === 'submit'
                  ? 'Approve and submit'
                  : r.op === 'folder.request'
                    ? 'Change access'
                    : 'Approve once'}
            </Button>
            <Button disabled={busy} onClick={() => send({ action: 'review', id, approve: false })}>
              Decline
            </Button>
          </Group>
        </article>
      ))}
    </section>
  )
  return (
    <>
      {fallback}
      {approvals}
    </>
  )
}
