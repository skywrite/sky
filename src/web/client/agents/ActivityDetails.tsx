import { Button, Group } from '@mantine/core'
import { Fragment } from 'react'
import type { Activity } from '#lib/agents/broker/protocol.ts'
import type { AgentSummary } from '#lib/agents/types.ts'
import { ActivityIcon } from './ActivityIcon.tsx'
import { address, evidence, providers, sources, type Focus } from './activityPresentation.ts'
import { agentHref, agentSettingsHref, agentWorkHref } from './routes.ts'

const actors = { owner: 'You', system: 'Sky', agent: 'Agent' }
type Field = [string, string | number | undefined]
function Fields({ items }: { items: Field[] }) {
  return (
    <dl className="sky-activity-fields">
      {items.map(([key, value]) =>
        value === undefined ? null : (
          <Fragment key={key}>
            <dt>{key}</dt>
            <dd>{value}</dd>
          </Fragment>
        ),
      )}
    </dl>
  )
}
function note(e: Activity, missing: boolean) {
  if (missing)
    return 'No result was recorded within three minutes. Verify the outcome with the service before retrying.'
  if (e.operation === 'send' && e.status === 'complete' && e.evidence === 'confirmed')
    return 'The provider accepted the message. Delivery to the recipient is unknown.'
  if (e.source === 'browser' && (e.operation === 'publish' || e.operation === 'signup') && e.status === 'complete')
    return 'The browser submitted the form. Check the site to verify the outcome.'
  if (e.source === 'network' && e.endpoint)
    return 'The Mac made a TCP policy decision. This alone cannot verify a connection or a website visit.'
  if (e.source === 'linux' && e.match)
    return 'One Mac decision matched the address and port within 15 seconds. The process association is uncertain.'
  if (e.source === 'work' && e.operation === 'approve') return 'This approval applies only to the private draft.'
  if (e.source === 'audit' && e.status === 'warning')
    return 'This is an advisory finding. Check the underlying records before taking action.'
}
type Props = {
  event: Activity
  missing: boolean
  timestamp: string
  agent: AgentSummary
  focus: Focus
  navigate: (to: string) => void
}
export function ActivityDetails({ event: e, missing, timestamp, agent, focus, navigate }: Props) {
  const explanation = note(e, missing)
  const references =
    e.citations ??
    (e.ref && (e.source === 'audit' || (!e.version && e.status === 'complete' && e.source === 'message'))
      ? [e.ref]
      : [])
  const { account, controls, access, process } = e
  const facts: Field[] = [
    ['Source', sources[e.source]],
    ['Evidence', missing ? 'No outcome recorded' : e.evidence ? evidence[e.evidence] : 'Earlier record'],
    ['Actor', e.actor && (e.actor === 'agent' ? agent.name : actors[e.actor])],
    ['Account', account && [providers[account.provider], account.label].join(' · ')],
    ['Belongs to', account && (account.owner === 'owner' ? 'You' : agent.name)],
    ['Destination', e.target ?? (e.endpoint && e.endpoint.transport.toUpperCase() + ' ' + address(e.endpoint))],
    ['Host hint', e.endpoint?.host && e.endpoint.host + ' · unverified'],
    ['Process', process && process.name + ' · PID ' + process.pid],
    ['Permission', e.permission],
    [
      'Monitoring',
      controls &&
        [
          controls.paused ? 'Broker paused' : 'Broker enabled',
          'TCP ' + controls.network,
          'Linux sampling ' + (controls.monitor ? 'on' : 'off'),
          'AI review ' + (controls.auditor ? 'on' : 'off'),
        ].join(' · '),
    ],
    ['Browser', controls && ['publish ' + controls.publish, 'signup ' + controls.signup].join(' · ')],
    ['Hourly limit', controls?.requestsPerHour],
    [
      'Access',
      access &&
        [
          'read ' + (access.read ? 'on' : 'off'),
          'deliver ' + (access.deliver ? 'on' : 'off'),
          'draft ' + (access.draft ? 'on' : 'off'),
          'send ' + access.send,
        ].join(' · '),
    ],
    ['Targets', access?.targets.join(', ')],
    ['Packages', e.packages?.join(', ') || undefined],
    ['Results', e.resultCount],
    ['Provider ID', e.receipt],
  ]
  const identifiers: Field[] = [
    ['Operation', e.operation],
    ['Status', e.status],
    ['Policy version', e.policyVersion],
    ['Parent PID', process?.parent],
    ['User ID', process?.uid],
    ['Start tick', process?.start],
    ['Account ID', account?.id],
    ['Approval', e.approval],
    ['Grant', e.grant],
    ['Replaced grant', e.previousGrant],
    ['Request', e.turn && e.turn + (e.source === 'work' ? '' : ' · reported by the agent')],
    ['Assignment', e.workId],
    ['Reference', e.ref],
    ['Trace', e.trace],
    ['Event', e.id],
  ]
  const related: [string, () => void][] = []
  if (e.trace && e.source !== 'linux' && e.source !== 'network')
    related.push(['Follow action', () => focus('Action history', { trace: e.trace }, true)])
  if (e.turn) related.push(['Related request', () => focus('Related request', { turn: e.turn }, true)])
  if (e.workId) related.push(['Assignment history', () => focus('Assignment history', { workId: e.workId }, true)])
  if (account) related.push(['Account history', () => focus(account.label, { account: account.id }, true)])
  if (e.grant) related.push(['Grant history', () => focus('Grant history', { grant: e.grant }, true)])
  if (e.policyVersion && e.operation !== 'settings')
    related.push(['Policy change', () => focus('Policy change', { policy: String(e.policyVersion) }, true)])
  if (e.match) related.push(['Possible Mac match', () => focus('Possible Mac match', { event: e.match }, true)])
  if (e.source === 'network' && e.status === 'allowed' && e.endpoint)
    related.push(['Possible Linux matches', () => focus('Decision and possible Linux matches', { match: e.id }, true)])
  references.forEach((ref, i) =>
    related.push([
      'View evidence' + (references.length > 1 ? ' ' + (i + 1) : ''),
      () => focus('Referenced event', { event: ref }, true),
    ]),
  )
  const software = e.source === 'software'
  const showReason = e.status === 'warning' || e.status === 'failed' || (e.status === 'denied' && e.source !== 'policy')
  return (
    <>
      <p className="sky-activity-stamp">{timestamp}</p>
      {showReason && <p>{e.detail}</p>}
      {e.status === 'review' && (
        <Group>
          <Button
            variant="primary"
            onClick={() => navigate(software ? agentSettingsHref(agent.key, 'software') : agentHref(agent.key, 'work'))}
          >
            {software ? 'Open Software in Settings' : 'Open Work'}
          </Button>
        </Group>
      )}
      {e.workId && (
        <Group>
          <Button variant="primary" onClick={() => navigate(agentWorkHref(agent.key, e.workId!))}>
            Open assignment
          </Button>
        </Group>
      )}
      {explanation && <p>{explanation}</p>}
      <Fields items={facts} />
      {related.length > 0 && (
        <div className="sky-activity-relations">
          {related.map(([label, go]) => (
            <button key={label} onClick={go}>
              {label}
              <ActivityIcon name="right" size={15} />
            </button>
          ))}
        </div>
      )}
      <details>
        <summary>Record Details</summary>
        {!showReason && <p>{e.detail}</p>}
        <Fields items={identifiers} />
      </details>
    </>
  )
}
