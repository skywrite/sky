import { Button, Group, Modal, PasswordInput, Select, Switch, TextInput } from '@mantine/core'
import { useEffect, useState } from 'react'
import type { Account, Grant, OwnerCommand, Preferences, Provider, Report } from '#lib/agents/broker/protocol.ts'
import type { AgentSummary } from '#lib/agents/types.ts'
import { AgentActivity } from './AgentActivity.tsx'
import { Monitoring } from './Monitoring.tsx'
import { request } from './request.ts'
import { agentHref } from './routes.ts'
import './BrokerPanel.css'

type WithoutRegistration<T> = T extends unknown ? Omit<T, 'registration'> : never
type Send = (command: WithoutRegistration<OwnerCommand>) => Promise<boolean>
type Props = { agent: AgentSummary; view: 'Work' | 'Profile' | 'Activity'; navigate: (to: string) => void }
type Controls = { send: Send; busy: boolean }
const names = { slack: 'Slack', gmail: 'Gmail', telegram: 'Telegram' }
const labels = { slack: 'Slack channel IDs', gmail: 'Email addresses', telegram: 'Beeper chat IDs' }
const choices = [
  { value: 'off', label: 'Disabled' },
  { value: 'review', label: 'Ask in Work' },
  { value: 'allow', label: 'Allow' },
]
const split = (text: string) => [
  ...new Set(
    text
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean),
  ),
]
const clock = new Intl.DateTimeFormat('sv-SE', {
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
})
const format = (at: number) => clock.format(at)

function Connect({ agent, send, busy }: Controls & { agent: AgentSummary }) {
  const [provider, choose] = useState<Provider>('slack')
  const [credential, enter] = useState('')
  const [personal, delegate] = useState(false)
  return (
    <details>
      <summary>Connect an account</summary>
      <div className="sky-broker-fields">
        <Select
          label="Service"
          data={Object.entries(names).map(([value, label]) => ({ value, label }))}
          value={provider}
          allowDeselect={false}
          onChange={(v) => {
            enter('')
            choose(v as Provider)
          }}
        />
        <Select
          label="Account owner"
          data={[
            { value: 'agent', label: agent.name },
            { value: 'personal', label: 'Me · delegate access' },
          ]}
          value={personal ? 'personal' : 'agent'}
          allowDeselect={false}
          onChange={(v) => delegate(v === 'personal')}
        />
        {provider === 'slack' && (
          <PasswordInput
            label="Slack user token"
            description="Use a user token for this member with channel history and posting scopes. Never paste it in agent chat."
            value={credential}
            autoComplete="off"
            onChange={(e) => enter(e.currentTarget.value)}
          />
        )}
        {provider === 'telegram' && (
          <TextInput
            label="Telegram account ID in Beeper"
            description="Connect Beeper Desktop on this Mac first."
            value={credential}
            onChange={(e) => enter(e.currentTarget.value)}
          />
        )}
        <p>Connecting gives {agent.name} no access until you save permissions. To reconnect, use the same identity.</p>
        <Group>
          <Button
            disabled={busy || (provider !== 'gmail' && !credential.trim())}
            onClick={async () => {
              if (await send({ action: 'connect', provider, credential, personal })) enter('')
            }}
          >
            {provider === 'gmail' ? 'Connect with Google' : 'Verify and connect'}
          </Button>
        </Group>
      </div>
    </details>
  )
}
function Access({
  account,
  grant,
  agent,
  send,
  busy,
}: Controls & { account: Account; grant?: Grant; agent: AgentSummary }) {
  const [targets, setTargets] = useState(grant?.targets.join(', ') ?? '')
  const [read, setRead] = useState(!!grant?.read)
  const [deliver, setDelivery] = useState(!!grant?.deliver)
  const [draft, setDraft] = useState(!!grant?.draft)
  const [mode, setMode] = useState<Grant['send']>(grant?.send ?? 'off')
  const [confirm, ask] = useState(false)
  const personal = account.home === 'owner'
  const label = names[account.provider] + ' · ' + account.label
  return (
    <details>
      <summary>
        {label}{' '}
        <small>
          {personal ? 'Yours' : agent.name + '’s'} ·{' '}
          {grant
            ? grant.targets.length === 1
              ? '1 destination'
              : grant.targets.length + ' destinations'
            : 'No access'}
        </small>
      </summary>
      <div className="sky-broker-fields">
        <TextInput
          label={labels[account.provider]}
          description="Separate exact destinations with commas."
          value={targets}
          onChange={(e) => setTargets(e.currentTarget.value)}
        />
        <Switch
          label="Read recent messages"
          checked={read}
          onChange={(e) => {
            setRead(e.currentTarget.checked)
            if (!e.currentTarget.checked) setDelivery(false)
          }}
        />
        {!personal && read && (
          <Switch
            label={'Save recent messages in ' + agent.name + '’s notebook'}
            description="Polls every three minutes. A busy conversation may have gaps."
            checked={deliver}
            onChange={(e) => setDelivery(e.currentTarget.checked)}
          />
        )}
        <Switch
          label="Save private drafts on this Mac"
          checked={draft}
          onChange={(e) => setDraft(e.currentTarget.checked)}
        />
        <Select
          label={'Send as ' + account.label}
          data={choices}
          value={mode}
          allowDeselect={false}
          onChange={(v) => setMode(v as Grant['send'])}
        />
        {mode === 'allow' && (
          <p>
            {agent.name} can send to these destinations as {account.label} without asking you.
          </p>
        )}
        <Group>
          <Button
            disabled={busy || !targets.trim()}
            onClick={() =>
              send({
                action: 'grant',
                account: account.id,
                previous: grant?.id ?? null,
                access: { targets: split(targets), read, draft, deliver, send: mode },
              })
            }
          >
            Save access
          </Button>
          {grant && (
            <Button disabled={busy} onClick={() => send({ action: 'revoke', account: account.id, grant: grant.id })}>
              Revoke access
            </Button>
          )}
          <Button variant="danger" disabled={busy} onClick={() => ask(true)}>
            Disconnect
          </Button>
        </Group>
      </div>
      <Modal opened={confirm} onClose={() => ask(false)} centered title={'Disconnect ' + label + '?'}>
        <p>
          This removes broker access for every agent using this identity. Existing messages and activity stay in place.
        </p>
        <Group>
          <Button onClick={() => ask(false)}>Cancel</Button>
          <Button variant="danger" disabled={busy} onClick={() => send({ action: 'disconnect', account: account.id })}>
            Disconnect account
          </Button>
        </Group>
      </Modal>
    </details>
  )
}
function Settings({ report, send, busy }: Controls & { report: Report }) {
  const [settings, set] = useState(report.settings)
  const [limit, setLimit] = useState(String(settings.requestsPerHour))
  const [ips, setIps] = useState(settings.destinations.join(', '))
  const [sites, setSites] = useState(settings.browserSites.join(', '))
  const [signup, setSignup] = useState(settings.signupAt.join(', '))
  const [publish, setPublish] = useState(settings.publishAt.join(', '))
  const [login, open] = useState('')
  const update = (patch: Partial<Preferences>) => set((s) => ({ ...s, ...patch }))
  const save = () =>
    send({
      action: 'settings',
      version: report.version,
      settings: {
        ...settings,
        requestsPerHour: Number(limit),
        destinations: split(ips),
        browserSites: split(sites),
        publishAt: split(publish),
        signupAt: split(signup),
      },
    })
  return (
    <div className="sky-broker-controls">
      <details>
        <summary>Network and Process Monitoring</summary>
        <div className="sky-broker-fields">
          <Select
            label="New outbound TCP connections"
            allowDeselect={false}
            value={settings.network}
            data={[
              { value: 'observe', label: 'Allow and record public connections' },
              { value: 'restrict', label: 'Allow only listed IPs' },
              { value: 'block', label: 'Block new connections' },
            ]}
            onChange={(v) => update({ network: v as Preferences['network'] })}
          />
          {settings.network === 'restrict' && (
            <TextInput
              label="Allowed IPv4 addresses"
              value={ips}
              description="Separate addresses with commas. Include a port to narrow access."
              onChange={(e) => setIps(e.currentTarget.value)}
            />
          )}
          <p>
            Restrictions can interrupt updates. DNS uses the VM resolver. Existing connections remain open until closed.
          </p>
          <Switch
            label="Sample Linux processes and connections"
            checked={settings.monitor}
            onChange={(e) => update({ monitor: e.currentTarget.checked })}
          />
        </div>
      </details>
      <details>
        <summary>Browser and Sign-ins</summary>
        <div className="sky-broker-fields">
          <TextInput
            label="Allowed HTTPS sites"
            description="Exact hostnames separated by commas. Save before opening the agent’s sign-in window on the Mac."
            value={sites}
            onChange={(e) => setSites(e.currentTarget.value)}
          />
          <p>Use dedicated accounts. A signed-in page can reveal private information or change state even when read.</p>
          {(['publish', 'signup'] as const).map((kind) => (
            <div key={kind}>
              <Select
                label={kind === 'publish' ? 'Publish a form' : 'Create an account'}
                data={choices}
                allowDeselect={false}
                value={settings[kind]}
                onChange={(v) => update({ [kind]: v })}
              />
              {settings[kind] !== 'off' && (
                <TextInput
                  label="Allowed submission URLs"
                  description="Exact HTTPS form endpoints, separated by commas. Use separate endpoints for each permission."
                  value={kind === 'publish' ? publish : signup}
                  onChange={(e) => (kind === 'publish' ? setPublish : setSignup)(e.currentTarget.value)}
                />
              )}
            </div>
          ))}
          {!!report.settings.browserSites.length && (
            <>
              <TextInput
                label="Sign-in page"
                value={login}
                placeholder="https://example.com/login"
                onChange={(e) => open(e.currentTarget.value)}
              />
              <Group>
                <Button disabled={busy || !login} onClick={() => send({ action: 'login', url: login })}>
                  Open agent browser on Mac
                </Button>
              </Group>
              <p>Close the window when finished. Sign-ins stay in this agent’s browser profile.</p>
            </>
          )}
        </div>
      </details>
      <details>
        <summary>Broker Limits and AI Review</summary>
        <div className="sky-broker-fields">
          <TextInput
            label="Messaging and browser requests per hour"
            type="number"
            min={1}
            max={3600}
            value={limit}
            onChange={(e) => setLimit(e.currentTarget.value)}
          />
          <Switch
            label="Review activity hourly"
            checked={settings.auditor}
            onChange={(e) => update({ auditor: e.currentTarget.checked })}
          />
          <p>
            Your Reasoning model receives recent activity metadata including destinations, account labels and process
            names. Model charges may apply. Findings appear in Activity.
          </p>
        </div>
      </details>
      <Group>
        <Button disabled={busy} onClick={save}>
          Save controls
        </Button>
      </Group>
    </div>
  )
}
export function BrokerPanel(props: Props) {
  return props.view === 'Activity' ? (
    <AgentActivity agent={props.agent} navigate={props.navigate} />
  ) : (
    <BrokerAccess {...props} />
  )
}
function BrokerAccess({ agent, view, navigate }: Props) {
  const path = '/' + agent.key + '/broker'
  const [report, set] = useState<Report>()
  const [busy, saving] = useState(false)
  const [error, fail] = useState('')
  const [problem, warn] = useState('')
  const [notice, notify] = useState('')
  const [url, signIn] = useState('')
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
    signIn('')
    try {
      const next = await request<Report>(path, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...command, registration: agent.registration }),
      })
      set(next)
      signIn(next.signIn ?? '')
      notify(
        next.signIn
          ? 'Complete sign-in on this Mac. Check Activity for the result.'
          : command.action === 'login'
            ? 'Opening the agent browser on your Mac.'
            : command.action === 'review'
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
  if (view === 'Work' && !report?.pending.length && !error && !notice) return null
  return (
    <section
      className="sky-agent-info sky-broker"
      aria-label={view === 'Profile' ? 'Accounts and Permissions' : 'Pending Approvals'}
    >
      {(error || problem) && <p role="alert">{error || problem}</p>}
      {notice && <p role="status">{notice}</p>}
      {url && (
        <a href={url} target="_blank" rel="noopener noreferrer">
          Continue to Google ↗
        </a>
      )}
      {!report && !problem && <p>Loading agent access…</p>}
      {report &&
        view === 'Work' &&
        report.pending.map(({ request: r, id, sender, at }) => (
          <article key={id}>
            <h3>
              {r.op === 'send' ? 'Send as ' + sender : r.purpose === 'signup' ? 'Create account' : 'Publish form'}
            </h3>
            <p>
              {format(at)} · {r.op === 'send' ? r.target : r.destination}
            </p>
            {r.op === 'send' ? (
              <>
                {r.replyTo && <p>Reply to {r.replyTo}</p>}
                {r.subject && <strong>{r.subject}</strong>}
                <div className="sky-broker-text">{r.text}</div>
              </>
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
                {r.op === 'send' ? 'Approve and send' : 'Approve and submit'}
              </Button>
              <Button disabled={busy} onClick={() => send({ action: 'review', id, approve: false })}>
                Decline
              </Button>
            </Group>
          </article>
        ))}
      {report && view === 'Profile' && (
        <>
          <Group justify="space-between">
            <h2>Accounts and Permissions</h2>
            <Button
              disabled={busy}
              onClick={() =>
                send({
                  action: 'settings',
                  version: report.version,
                  settings: { ...report.settings, paused: !report.settings.paused },
                })
              }
            >
              {report.settings.paused ? 'Resume broker' : 'Pause broker'}
            </Button>
          </Group>
          <p>
            {report.settings.paused
              ? 'Messaging, browser actions and new mediated TCP connections are paused.'
              : report.connected
                ? 'Broker connected.'
                : 'Broker offline. Start the agent and check its connection.'}{' '}
            Stop the agent to interrupt running work.
          </p>
          <Group>
            <Button onClick={() => navigate(agentHref(agent.key, 'work'))}>Approvals · {report.pending.length}</Button>
            <Button onClick={() => navigate(agentHref(agent.key, 'activity'))}>View activity</Button>
          </Group>
          {!report.accounts.length && (
            <p>
              Connect {agent.name}’s own account or delegate access to yours. You choose which conversations to share.
            </p>
          )}
          {report.accounts.map((a) => {
            const grant = report.grants.find((g) => g.account === a.id)
            return (
              <Access key={a.id + '-' + grant?.id} agent={agent} account={a} grant={grant} send={send} busy={busy} />
            )
          })}
          <Connect agent={agent} send={send} busy={busy} />
          <h3>Host Controls</h3>
          <Monitoring agent={agent} report={report} />
          <Settings key={report.version} report={report} send={send} busy={busy} />
        </>
      )}
    </section>
  )
}
