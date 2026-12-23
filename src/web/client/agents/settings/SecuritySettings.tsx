import { Button, NumberInput, SegmentedControl, Stack, Switch, TextInput } from '@mantine/core'
import { useMediaQuery } from '@mantine/hooks'
import { useState } from 'react'
import type { Preferences, Report as BrokerReport } from '#lib/agents/broker/protocol.ts'
import type { AgentSummary } from '#lib/agents/types.ts'
import { Monitoring } from '../Monitoring.tsx'
import { agentHref } from '../routes.ts'
import { ChipInput } from './ChipInput.tsx'
import type { BrokerSend } from './useAgentSettingsData.ts'

const HOST_RE = /^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,63}$/
const IPV4_RE = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})(?::(\d{1,5}))?$/

const ACTION_CHOICES = [
  { value: 'off', label: 'Disabled' },
  { value: 'review', label: 'Ask in Work' },
  { value: 'allow', label: 'Allow' },
]

function validateHostname(value: string): string | undefined {
  const normalized = value.toLowerCase()
  if (normalized.length > 253 || !HOST_RE.test(normalized)) {
    return 'Enter an exact hostname like docs.example.com (without https:// or a path).'
  }
  return undefined
}

function validateDestination(value: string): string | undefined {
  const match = IPV4_RE.exec(value)
  if (!match) return 'Enter an IPv4 address, optionally with :port (e.g. 203.0.113.10:443).'
  const octets = match.slice(1, 5).map(Number)
  if (octets.some((octet) => octet > 255)) return 'Each IPv4 octet must be between 0 and 255.'
  if (match[5] !== undefined) {
    const port = Number(match[5])
    if (port < 1 || port > 65535) return 'Port must be between 1 and 65535.'
  }
  return undefined
}

function validateHttpsUrl(value: string): string | undefined {
  try {
    const parsed = new URL(value)
    if (parsed.protocol !== 'https:') return 'Use an exact https:// endpoint URL.'
    return undefined
  } catch {
    return 'Enter a valid https:// URL.'
  }
}

function sameList(a: readonly string[], b: readonly string[]) {
  return a.length === b.length && a.every((value, index) => value === b[index])
}

function SecurityForm({
  agent,
  report,
  busy,
  send,
  navigate,
}: {
  agent: AgentSummary
  report: BrokerReport
  busy: boolean
  send: BrokerSend
  navigate: (to: string) => void
}) {
  const saved = report.settings
  const phone = useMediaQuery('(max-width: 650px)', undefined, { getInitialValueInEffect: false })
  const [network, setNetwork] = useState<Preferences['network']>(saved.network)
  const [destinations, setDestinations] = useState<string[]>(saved.destinations)
  const [monitor, setMonitor] = useState(saved.monitor)
  const [browserSites, setBrowserSites] = useState<string[]>(saved.browserSites)
  const [publish, setPublish] = useState<Preferences['publish']>(saved.publish)
  const [publishAt, setPublishAt] = useState<string[]>(saved.publishAt)
  const [signup, setSignup] = useState<Preferences['signup']>(saved.signup)
  const [signupAt, setSignupAt] = useState<string[]>(saved.signupAt)
  const [requestsPerHour, setRequestsPerHour] = useState<string | number>(saved.requestsPerHour)
  const [auditor, setAuditor] = useState(saved.auditor)
  const [loginUrl, setLoginUrl] = useState('')

  const rateError =
    typeof requestsPerHour !== 'number' ||
    !Number.isInteger(requestsPerHour) ||
    requestsPerHour < 1 ||
    requestsPerHour > 3600
      ? 'Enter a whole number between 1 and 3,600.'
      : undefined

  const normalizedSites = browserSites.map((site) => site.toLowerCase())
  const dirty =
    network !== saved.network ||
    !sameList(destinations, saved.destinations) ||
    monitor !== saved.monitor ||
    !sameList(normalizedSites, saved.browserSites) ||
    publish !== saved.publish ||
    !sameList(publishAt, saved.publishAt) ||
    signup !== saved.signup ||
    !sameList(signupAt, saved.signupAt) ||
    requestsPerHour !== saved.requestsPerHour ||
    auditor !== saved.auditor

  const loginError = loginUrl.trim() ? validateHttpsUrl(loginUrl.trim()) : undefined

  async function save() {
    if (busy || rateError || !dirty) return
    await send({
      action: 'settings',
      version: report.version,
      settings: {
        ...saved,
        network,
        destinations,
        monitor,
        browserSites: normalizedSites,
        publish,
        publishAt,
        signup,
        signupAt,
        requestsPerHour: Number(requestsPerHour),
        auditor,
      },
    })
  }

  return (
    <>
      <div className="sky-as-block">
        <div className="sky-as-block-head">
          <span>Network &amp; Monitoring</span>
          <span className="sky-as-status">
            <span
              className="sky-as-dot"
              data-tone={saved.paused ? 'attention' : report.connected ? 'running' : 'stopped'}
            />
            {saved.paused ? 'Broker paused' : report.connected ? 'Broker connected' : 'Broker offline'}
          </span>
        </div>
        <div className="sky-as-block-pad">
          <div className="sky-as-block-note">
            <Monitoring agent={agent} report={report} />
          </div>

          <div className="sky-as-set-row" data-stack="true">
            <div className="sky-as-set-label" style={{ marginBottom: 8 }}>
              New outbound TCP connections
            </div>
            <SegmentedControl
              fullWidth
              orientation={phone ? 'vertical' : 'horizontal'}
              aria-label="New outbound TCP connections"
              disabled={busy}
              value={network}
              onChange={(value) => setNetwork(value as Preferences['network'])}
              data={[
                { value: 'observe', label: 'Observe public connections' },
                { value: 'restrict', label: 'Allowlisted IPs only' },
                { value: 'block', label: 'Block new connections' },
              ]}
            />
            {network === 'restrict' && (
              <div style={{ marginTop: 14 }}>
                <ChipInput
                  label="Allowed IPv4 addresses"
                  description="Add IPv4 addresses (optionally with :port) and press Enter."
                  placeholder="e.g. 203.0.113.10:443"
                  values={destinations}
                  validate={validateDestination}
                  disabled={busy}
                  onChange={setDestinations}
                />
              </div>
            )}
            <p className="sky-as-set-sub" style={{ marginTop: 10 }}>
              Restrictions can interrupt updates. DNS uses the VM resolver. Existing connections remain open until
              closed.
            </p>
          </div>

          <div className="sky-as-set-row">
            <div className="sky-as-set-txt">
              <div className="sky-as-set-label">Sample Linux processes &amp; sockets</div>
              <div className="sky-as-set-sub">
                Records periodic process and socket samples inside the VM for Activity cross-checks.
              </div>
            </div>
            <div className="sky-as-set-ctl">
              <Switch
                aria-label="Sample Linux processes and connections"
                checked={monitor}
                disabled={busy}
                onChange={(event) => setMonitor(event.currentTarget.checked)}
              />
            </div>
          </div>
        </div>
      </div>

      <div className="sky-as-block">
        <div className="sky-as-block-head">Browser &amp; Sign-ins</div>
        <div className="sky-as-block-pad">
          <Stack gap="md">
            <ChipInput
              label="Allowed HTTPS sites"
              description="Exact hostnames. Save before opening the agent’s sign-in window on this Mac."
              placeholder="e.g. docs.example.com"
              values={browserSites}
              validate={validateHostname}
              disabled={busy}
              onChange={(next) => setBrowserSites(next.map((item) => item.toLowerCase()))}
            />
            <p className="sky-as-block-note" style={{ margin: 0 }}>
              Use dedicated accounts. A signed-in page can reveal private information or change state even when read.
            </p>

            <div className="sky-as-set-row" data-stack="true">
              <div className="sky-as-set-label" style={{ marginBottom: 8 }}>
                Publish a form
              </div>
              <SegmentedControl
                fullWidth
                orientation={phone ? 'vertical' : 'horizontal'}
                aria-label="Publish a form"
                disabled={busy}
                value={publish}
                onChange={(value) => setPublish(value as Preferences['publish'])}
                data={ACTION_CHOICES}
              />
              {publish !== 'off' && (
                <div style={{ marginTop: 12 }}>
                  <ChipInput
                    label="Allowed publish URLs"
                    description="Exact HTTPS form endpoints. Use separate endpoints for each permission."
                    placeholder="https://example.com/submit"
                    values={publishAt}
                    validate={validateHttpsUrl}
                    disabled={busy}
                    onChange={setPublishAt}
                  />
                </div>
              )}
            </div>

            <div className="sky-as-set-row" data-stack="true">
              <div className="sky-as-set-label" style={{ marginBottom: 8 }}>
                Create an account
              </div>
              <SegmentedControl
                fullWidth
                orientation={phone ? 'vertical' : 'horizontal'}
                aria-label="Create an account"
                disabled={busy}
                value={signup}
                onChange={(value) => setSignup(value as Preferences['signup'])}
                data={ACTION_CHOICES}
              />
              {signup !== 'off' && (
                <div style={{ marginTop: 12 }}>
                  <ChipInput
                    label="Allowed sign-up URLs"
                    description="Exact HTTPS sign-up endpoints. Use separate endpoints for each permission."
                    placeholder="https://example.com/signup"
                    values={signupAt}
                    validate={validateHttpsUrl}
                    disabled={busy}
                    onChange={setSignupAt}
                  />
                </div>
              )}
            </div>

            {saved.browserSites.length > 0 && (
              <div className="sky-as-set-row" data-stack="true">
                <TextInput
                  label="Sign-in page"
                  description="Close the window when finished. Sign-ins stay in this agent’s browser profile."
                  placeholder="https://example.com/login"
                  value={loginUrl}
                  error={loginError}
                  disabled={busy}
                  onChange={(event) => setLoginUrl(event.currentTarget.value)}
                />
                <div style={{ marginTop: 10 }}>
                  <Button
                    size="sm"
                    disabled={busy || !loginUrl.trim() || Boolean(loginError)}
                    onClick={() => void send({ action: 'login', url: loginUrl.trim() })}
                  >
                    Open agent browser on Mac
                  </Button>
                </div>
              </div>
            )}
          </Stack>
        </div>
      </div>

      <div className="sky-as-block">
        <div className="sky-as-block-head">Limits &amp; AI Review</div>
        <div className="sky-as-block-pad">
          <div className="sky-as-set-row">
            <div className="sky-as-set-txt">
              <div className="sky-as-set-label">Broker requests per hour</div>
              <div className="sky-as-set-sub">Messaging and browser requests mediated per hour (1 – 3,600).</div>
            </div>
            <div className="sky-as-set-ctl" style={{ minWidth: 150 }}>
              <NumberInput
                aria-label="Messaging and browser requests per hour"
                min={1}
                max={3600}
                allowDecimal={false}
                value={requestsPerHour}
                error={rateError}
                disabled={busy}
                onChange={setRequestsPerHour}
              />
            </div>
          </div>

          <div className="sky-as-set-row">
            <div className="sky-as-set-txt">
              <div className="sky-as-set-label">Hourly AI activity review</div>
              <div className="sky-as-set-sub">
                Your Reasoning model receives recent activity metadata including destinations, account labels, and
                process names. Model charges may apply. Findings appear in{' '}
                <a
                  className="sky-as-ext-link"
                  href={agentHref(agent.key, 'activity')}
                  onClick={(event) => {
                    event.preventDefault()
                    navigate(agentHref(agent.key, 'activity'))
                  }}
                >
                  Activity
                </a>
                .
              </div>
            </div>
            <div className="sky-as-set-ctl">
              <Switch
                aria-label="Review activity hourly"
                checked={auditor}
                disabled={busy}
                onChange={(event) => setAuditor(event.currentTarget.checked)}
              />
            </div>
          </div>
        </div>
      </div>

      <div className="sky-as-savebar">
        <span className="sky-as-savebar-status" data-dirty={dirty || undefined}>
          {dirty ? 'Unsaved security control changes' : 'Security controls are up to date.'}
        </span>
        <Button
          variant="primary"
          loading={busy}
          disabled={!dirty || Boolean(rateError) || busy}
          onClick={() => void save()}
        >
          Save controls
        </Button>
      </div>
    </>
  )
}

export function SecuritySettings({
  agent,
  report,
  error,
  busy,
  send,
  reload,
  navigate,
}: {
  agent: AgentSummary
  report?: BrokerReport
  error: string
  busy: boolean
  send: BrokerSend
  reload: () => void
  navigate: (to: string) => void
}) {
  return (
    <section className="sky-as-pane" aria-label="Security & Controls">
      <div className="sky-as-pane-head">
        <div>
          <h2>Security &amp; Controls</h2>
          <p>Control outbound TCP connections, allowed browser sites, rate limits, and automated AI review.</p>
        </div>
        {report && (
          <Button
            variant={report.settings.paused ? 'primary' : 'default'}
            disabled={busy}
            onClick={() =>
              void send({
                action: 'settings',
                version: report.version,
                settings: { ...report.settings, paused: !report.settings.paused },
              })
            }
          >
            {report.settings.paused ? 'Resume broker' : 'Pause broker'}
          </Button>
        )}
      </div>

      {report?.settings.paused && (
        <div className="sky-as-banner">
          <div className="sky-as-banner-copy">
            <strong>Broker is paused</strong>
            <p>
              Messaging, browser actions, and new mediated TCP connections are paused. Stop the agent to interrupt
              running work.
            </p>
          </div>
        </div>
      )}

      {error && (
        <p role="alert">
          {error}{' '}
          {!report && (
            <Button size="sm" onClick={reload}>
              Retry
            </Button>
          )}
        </p>
      )}
      {!report && !error && <p role="status">Loading security controls…</p>}

      {report && (
        <SecurityForm key={report.version} agent={agent} report={report} busy={busy} send={send} navigate={navigate} />
      )}
    </section>
  )
}
