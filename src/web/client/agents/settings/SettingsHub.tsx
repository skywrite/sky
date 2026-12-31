import { Button } from '@mantine/core'
import { useEffect, useState } from 'react'
import type { Report as BrokerReport } from '#lib/agents/broker/protocol.ts'
import type { InferenceSettings } from '#lib/agents/inference/manager.ts'
import type { RepositoryReport } from '#lib/agents/repositories.ts'
import { planName, plans, type MachineSample } from '#lib/agents/resources.ts'
import { pendingReviews, type SoftwareReport } from '#lib/agents/software/policy.ts'
import type { AgentAction, AgentSummary } from '#lib/agents/types.ts'
import type { AgentMoneyGrant, EffectiveAuthority } from '#lib/money/types.ts'
import type { Summary as CollectionSummary } from '../../../../service/handler/collections/types.ts'
import { formatMoney } from '../../money/format.ts'
import { moneyRequest } from '../../money/request.ts'
import { inPlace } from '../../shell/inPlace.ts'
import { restartBlock, vmRunning } from '../lifecycle.ts'
import { agentSettingsHref, type AgentSettingsSection } from '../routes.ts'
import { SettingsIcon, type SettingsIconName } from './SettingsIcon.tsx'

interface HubRow {
  id: AgentSettingsSection
  group: 'General' | 'Access & Data' | 'AI & Compute' | 'Security & System' | 'Lifecycle'
  title: string
  description: string
  icon: SettingsIconName
  tone: 'blue' | 'violet' | 'mint' | 'green' | 'orange' | 'red'
}

const ROWS: readonly HubRow[] = [
  {
    id: 'identity',
    group: 'General',
    title: 'Identity & Brief',
    description: 'Name, portrait, role, time zone, starting brief, and lessons',
    icon: 'user',
    tone: 'blue',
  },
  {
    id: 'accounts',
    group: 'Access & Data',
    title: 'Accounts & Permissions',
    description: 'Connected Slack, Gmail, and Telegram grants',
    icon: 'mail',
    tone: 'violet',
  },
  {
    id: 'purchasing',
    group: 'Access & Data',
    title: 'Purchasing',
    description: 'Approval policy, payment method, and auto-buy rules',
    icon: 'wallet',
    tone: 'green',
  },
  {
    id: 'resources',
    group: 'Access & Data',
    title: 'Resources',
    description: 'Calendars, linked folders, shared collections and GitHub repositories',
    icon: 'folder',
    tone: 'mint',
  },
  {
    id: 'models',
    group: 'AI & Compute',
    title: 'AI & Shared Models',
    description: 'Coding harness, model, shared provider keys and daily limits',
    icon: 'spark',
    tone: 'blue',
  },
  {
    id: 'machine',
    group: 'AI & Compute',
    title: 'Machine & Work Limits',
    description: 'VM size, live CPU/RAM/disk usage, and attempt budgets',
    icon: 'cpu',
    tone: 'green',
  },
  {
    id: 'security',
    group: 'Security & System',
    title: 'Security & Controls',
    description: 'Broker pause, outbound TCP network, browser sites, and AI review',
    icon: 'shield',
    tone: 'orange',
  },
  {
    id: 'software',
    group: 'Security & System',
    title: 'Software & Updates',
    description: 'Portable tools, Ubuntu packages, pending reviews and maintenance',
    icon: 'box',
    tone: 'mint',
  },
  {
    id: 'danger',
    group: 'Lifecycle',
    title: 'Danger Zone',
    description: 'Stop agent or move workspace and VM to Trash',
    icon: 'trash',
    tone: 'red',
  },
]

const GROUPS: readonly HubRow['group'][] = [
  'General',
  'Access & Data',
  'AI & Compute',
  'Security & System',
  'Lifecycle',
]

export function SettingsHub({
  agent,
  ready,
  pending,
  busy,
  available,
  control,
  navigate,
  broker,
  brokerError,
  inference,
  inferenceError,
  software,
  softwareError,
  usage,
  repositories,
  collections,
}: {
  agent: AgentSummary
  ready: boolean
  pending: boolean
  busy: boolean
  available: boolean
  control: (action: AgentAction) => void
  navigate: (to: string) => void
  broker?: BrokerReport
  brokerError?: string
  inference?: InferenceSettings
  inferenceError?: string
  software?: SoftwareReport
  softwareError?: string
  usage?: MachineSample
  repositories?: RepositoryReport
  collections?: CollectionSummary[]
}) {
  const activePlan = agent.plan ?? { ...plans.Standard, machine: agent.actual ?? plans.Standard.machine }
  const { machine, work } = activePlan
  const presetLabel = planName(activePlan)
  const vmState = pending ? agent.status : vmRunning(agent) ? 'running' : 'stopped'
  const memoryGiB = machine.memory / 1024
  const cpuPct = usage?.cpu !== undefined ? Math.min(100, Math.max(0, Math.round(usage.cpu))) : undefined
  const ramUsedGiB = usage?.usedMiB !== undefined ? usage.usedMiB / 1024 : undefined
  const ramPct =
    usage?.usedMiB !== undefined
      ? Math.min(100, Math.round((usage.usedMiB / (agent.actual ?? machine).memory) * 100))
      : 0
  const diskPct =
    usage?.diskUsedGiB !== undefined && usage?.diskTotalGiB
      ? Math.min(100, Math.round((usage.diskUsedGiB / usage.diskTotalGiB) * 100))
      : 0

  const reqPct =
    inference && inference.dailyRequests !== undefined
      ? Math.min(100, Math.round((inference.usage.requests / Math.max(1, inference.dailyRequests)) * 100))
      : undefined

  const pendingPkgCount = pendingReviews(software?.history ?? []).length
  const maintenanceAlert = agent.maintenance?.filter((item) => item.state === 'decision' || item.state === 'blocked')
  const softwareAlertCount = pendingPkgCount + (maintenanceAlert?.length ?? 0)

  const go = (section: AgentSettingsSection) => navigate(agentSettingsHref(agent.key, section))
  const [purchasing, setPurchasing] = useState<{ grant: AgentMoneyGrant; authority: EffectiveAuthority } | null>(null)
  useEffect(() => {
    let alive = true
    void moneyRequest<{ grant: AgentMoneyGrant; authority: EffectiveAuthority }>(
      `/agents/${encodeURIComponent(agent.key)}`,
    )
      .then((res) => {
        if (alive) setPurchasing(res)
      })
      .catch(() => {})
    return () => {
      alive = false
    }
  }, [agent.key])

  const summaryOf = (id: AgentSettingsSection): { primary?: string; secondary?: string; alert?: string } => {
    switch (id) {
      case 'identity':
        return { primary: agent.role, secondary: agent.timezone }
      case 'accounts': {
        if (!broker) return { primary: brokerError ? 'Unavailable' : 'Loading…' }
        const count = broker.accounts.length
        const pendingApprovals = broker.pending.length
        return {
          primary: count === 0 ? 'None connected' : count === 1 ? '1 connected' : count + ' connected',
          secondary: broker.settings.paused
            ? 'Broker paused'
            : pendingApprovals
              ? pendingApprovals + (pendingApprovals === 1 ? ' approval waiting' : ' approvals waiting')
              : broker.connected
                ? 'Broker connected'
                : 'Broker offline',
        }
      }
      case 'purchasing': {
        if (!purchasing) return { primary: 'Off', secondary: 'No payment access' }
        if (purchasing.authority.paused && purchasing.grant.level !== 'off') return { alert: 'Paused' }
        const label = {
          off: 'Off',
          propose: 'Approve every purchase',
          execute_review: 'Approve every purchase',
          buy_within_limits: 'Buy automatically',
        }[purchasing.grant.level]
        const secondary =
          purchasing.grant.level === 'off'
            ? 'No payment access'
            : purchasing.grant.level === 'buy_within_limits' && purchasing.grant.autoApproveUpToMinor !== null
              ? `Auto ≤ ${formatMoney({ currency: purchasing.authority.currency, minor: purchasing.grant.autoApproveUpToMinor })}`
              : (purchasing.authority.walletLabel ?? 'Asks you every time')
        return { primary: label, secondary }
      }
      case 'resources': {
        const colCount = collections?.length
        const repoCount = repositories?.entries.length
        if (colCount === undefined && repoCount === undefined) return { primary: 'Loading…' }
        const parts: string[] = []
        if (broker?.folderCount) parts.push(broker.folderCount + (broker.folderCount === 1 ? ' folder' : ' folders'))
        if (broker?.calendarCount)
          parts.push(broker.calendarCount + (broker.calendarCount === 1 ? ' calendar' : ' calendars'))
        if (colCount !== undefined) parts.push(colCount + (colCount === 1 ? ' collection' : ' collections'))
        if (repoCount !== undefined) parts.push(repoCount + (repoCount === 1 ? ' repo' : ' repos'))
        return {
          primary: parts.join(' · ') || 'None shared',
          secondary: broker?.folderCount
            ? 'Folder access on your Mac'
            : repoCount
              ? 'Copies in VM ~/code'
              : 'Read-only excerpts',
        }
      }
      case 'models': {
        if (!inference) return { primary: inferenceError ? 'Unavailable' : 'Loading…' }
        return {
          primary:
            inference.enabled || agent.harness === 'codex'
              ? inference.dailyRequests !== undefined
                ? `${inference.usage.requests} / ${inference.dailyRequests} today`
                : `${inference.usage.requests} today`
              : 'Sharing off',
          secondary:
            agent.harness === 'codex'
              ? 'Codex subscription' + (inference.enabled ? ' · Shared keys' : '')
              : inference.enabled
                ? inference.connected
                  ? 'Host keys · Connected'
                  : 'Waiting to connect'
                : 'Separate keys',
        }
      }
      case 'machine':
        return {
          primary: `${presetLabel} · ${machine.cpus} vCPUs`,
          secondary: ready
            ? cpuPct !== undefined && ramUsedGiB !== undefined
              ? `${cpuPct}% CPU · ${ramUsedGiB.toFixed(1)} GiB RAM`
              : `${memoryGiB} GiB RAM · ${work.minutes} min`
            : agent.unresponsive
              ? 'Needs attention'
              : pending
                ? agent.message
                : 'Stopped',
        }
      case 'security': {
        if (!broker) return { primary: brokerError ? 'Unavailable' : 'Loading…' }
        if (broker.settings.paused) return { alert: 'Broker paused' }
        const net = { observe: 'Observing TCP', restrict: 'Allowlisted IPs', block: 'TCP blocked' }[
          broker.settings.network
        ]
        const siteCount = broker.settings.browserSites.length
        return {
          primary: net,
          secondary: `${siteCount} ${siteCount === 1 ? 'site' : 'sites'} · AI review ${broker.settings.auditor ? 'on' : 'off'}`,
        }
      }
      case 'software': {
        if (softwareAlertCount > 0) {
          return {
            alert:
              maintenanceAlert?.length && !pendingPkgCount
                ? 'Maintenance needs review'
                : `${softwareAlertCount} ${softwareAlertCount === 1 ? 'review' : 'reviews'}`,
          }
        }
        if (!software) return { primary: softwareError ? 'Unavailable' : 'Loading…' }
        const install = { automatic: 'Automatic', ask: 'Ask first', off: 'Disabled' }[software.settings.install]
        const pkgCount =
          software.inventory || software.tools
            ? (software.inventory?.installed.length ?? 0) + (software.tools?.length ?? 0)
            : undefined
        return {
          primary: install,
          secondary:
            `Maintenance ${software.settings.maintenance ? 'on' : 'off'}` +
            (pkgCount !== undefined ? ` · ${pkgCount} pkgs` : ''),
        }
      }
      case 'danger':
        return { primary: 'Stop or move to Trash' }
    }
  }

  return (
    <div className="sky-as" aria-label="Agent Settings">
      {!ready ? (
        <div className="sky-as-banner" data-kind={agent.status === 'failed' ? 'attention' : 'stopped'}>
          <div className="sky-as-banner-copy">
            <strong>{agent.status === 'failed' ? agent.message : `${agent.name} is ${agent.status}`}</strong>
            <p>
              {pending
                ? 'You can leave this page and return to check progress.'
                : agent.removeCredentials
                  ? 'SmolVM can’t start this VM while it has a direct credential. Check that shared models are on, remove the credential in a terminal, then start the agent.'
                  : agent.unresponsive
                    ? 'Restarting interrupts running work and keeps the notebook, data and VM disk.'
                    : 'The notebook, data, and VM disk are saved. Start the agent to chat, view live usage, or connect repositories.'}
            </p>
            {agent.removeCredentials && <code className="sky-agent-command">{agent.removeCredentials}</code>}
          </div>
          {!pending && available && (
            <Button
              variant="primary"
              loading={busy}
              disabled={agent.unresponsive && !!restartBlock(agent, software?.running)}
              onClick={() => control(agent.unresponsive ? 'restart' : 'start')}
            >
              {agent.unresponsive
                ? 'Restart agent'
                : agent.status === 'failed' && !agent.down
                  ? 'Retry setup'
                  : 'Start agent'}
            </Button>
          )}
        </div>
      ) : agent.removeCredentials ? (
        <div className="sky-as-banner">
          <div className="sky-as-banner-copy">
            <strong>Direct SmolVM credential detected</strong>
            <p>
              If this VM stops, Sky can’t restart it with network controls until you remove the direct credential in a
              terminal:
            </p>
            <code className="sky-agent-command">{agent.removeCredentials}</code>
          </div>
          <Button variant="primary" size="sm" onClick={() => go('models')}>
            Review AI Models →
          </Button>
        </div>
      ) : softwareAlertCount > 0 ? (
        <div className="sky-as-banner">
          <div className="sky-as-banner-copy">
            <strong>
              {pendingPkgCount > 0
                ? `${pendingPkgCount} ${pendingPkgCount === 1 ? 'package needs' : 'packages need'} your review`
                : 'Maintenance needs your attention'}
            </strong>
            <p>
              {pendingPkgCount > 0
                ? 'Review the requested software changes before installation.'
                : maintenanceAlert?.[0]?.message || 'Inspect the maintenance report in Software & Updates.'}
            </p>
          </div>
          <Button variant="primary" size="sm" onClick={() => go('software')}>
            Review in Software →
          </Button>
        </div>
      ) : broker?.settings.paused ? (
        <div className="sky-as-banner">
          <div className="sky-as-banner-copy">
            <strong>Broker is paused</strong>
            <p>Messaging, browser actions, and new mediated TCP connections are blocked until you resume.</p>
          </div>
          <Button variant="primary" size="sm" onClick={() => go('security')}>
            Open Security →
          </Button>
        </div>
      ) : agent.status === 'degraded' ? (
        <div className="sky-as-banner">
          <div className="sky-as-banner-copy">
            <strong>{agent.name} needs attention</strong>
            <p>{agent.message}</p>
          </div>
        </div>
      ) : null}

      <div className="sky-as-hero-grid">
        <section className="sky-as-hero" data-tone="blue" aria-label="Machine & Workspace summary">
          <header>
            <span className="sky-as-hero-icon">
              <SettingsIcon name="cpu" />
            </span>
            <h2>Machine &amp; Workspace</h2>
          </header>
          <div className="sky-as-hero-primary">{presetLabel}</div>
          <p className="sky-as-hero-sub">
            {machine.cpus} vCPUs · {memoryGiB} GiB RAM · {work.minutes} min / attempt · {work.missions}{' '}
            {work.missions === 1 ? 'mission' : 'missions'}
          </p>
          {ready && usage ? (
            <div className="sky-as-hero-meters">
              <div>
                <div className="sky-as-meter-label">
                  <span>CPU</span>
                  <strong>{cpuPct !== undefined ? `${cpuPct}%` : '—'}</strong>
                </div>
                <div className="sky-as-meter-track">
                  <div className="sky-as-meter-fill" style={{ width: `${cpuPct ?? 0}%` }} />
                </div>
              </div>
              <div>
                <div className="sky-as-meter-label">
                  <span>RAM</span>
                  <strong>{ramUsedGiB !== undefined ? `${ramUsedGiB.toFixed(1)}G` : '—'}</strong>
                </div>
                <div className="sky-as-meter-track">
                  <div className="sky-as-meter-fill" style={{ width: `${ramPct}%` }} />
                </div>
              </div>
              <div>
                <div className="sky-as-meter-label">
                  <span>Disk</span>
                  <strong>{usage.diskUsedGiB !== undefined ? `${usage.diskUsedGiB.toFixed(1)}G` : '—'}</strong>
                </div>
                <div className="sky-as-meter-track">
                  <div className="sky-as-meter-fill" style={{ width: `${diskPct}%` }} />
                </div>
              </div>
            </div>
          ) : (
            <p className="sky-as-hero-sub">
              {ready ? `Local address · 127.0.0.1:${agent.port}` : `Workspace saved · 127.0.0.1:${agent.port}`}
            </p>
          )}
          <footer>
            <span className="sky-as-status">
              <span className="sky-as-dot" data-tone={ready ? 'running' : 'stopped'} />
              {ready && software?.inventory
                ? `Linux ${software.inventory.kernel.split('-')[0]}` +
                  (software.versions ? ` · SmolVM ${software.versions.smolvm}` : '')
                : 'VM ' + vmState}
            </span>
            <a
              className="sky-as-hero-link"
              href={agentSettingsHref(agent.key, 'machine')}
              onClick={(event) => inPlace(event, () => go('machine'))}
            >
              Configure →
            </a>
          </footer>
        </section>

        <section className="sky-as-hero" data-tone="mint" aria-label="AI & Security summary">
          <header>
            <span className="sky-as-hero-icon">
              <SettingsIcon name="spark" />
            </span>
            <h2>AI &amp; Security</h2>
          </header>
          <div className="sky-as-hero-primary">
            {!inference
              ? inferenceError
                ? 'Unavailable'
                : 'Loading…'
              : inference.enabled || agent.harness === 'codex'
                ? inference.dailyRequests !== undefined
                  ? `${inference.usage.requests} / ${inference.dailyRequests} requests`
                  : `${inference.usage.requests} ${inference.usage.requests === 1 ? 'request' : 'requests'}`
                : 'Shared models off'}
          </div>
          <p className="sky-as-hero-sub">
            {!inference
              ? inferenceError
                ? 'Could not reach shared model settings.'
                : 'Checking shared model access and broker status.'
              : inference.enabled
                ? (inference.dailyImages !== undefined
                    ? `Today · ${inference.usage.images} of ${inference.dailyImages} ${inference.dailyImages === 1 ? 'image' : 'images'}`
                    : inference.dailyRequests === undefined
                      ? `Today · ${inference.usage.images} ${inference.usage.images === 1 ? 'image' : 'images'} · Unlimited`
                      : `Today · ${inference.usage.images} ${inference.usage.images === 1 ? 'image' : 'images'}`) +
                  (inference.openRouterMaxPrice !== undefined
                    ? ` · OpenRouter cap $${inference.openRouterMaxPrice}/1M`
                    : '')
                : agent.harness === 'codex'
                  ? 'Codex subscription only. Other models use the agent’s own connections.'
                  : 'Using credentials configured inside the agent’s own Sky.'}
          </p>
          {(inference?.enabled || agent.harness === 'codex') && reqPct !== undefined && (
            <div className="sky-as-hero-meters" data-cols="1">
              <div>
                <div className="sky-as-meter-label">
                  <span>Daily request budget</span>
                  <strong>{reqPct}%</strong>
                </div>
                <div className="sky-as-meter-track">
                  <div className="sky-as-meter-fill" style={{ width: `${reqPct}%` }} />
                </div>
              </div>
            </div>
          )}
          <footer>
            <span className="sky-as-status">
              <span
                className="sky-as-dot"
                data-tone={broker?.settings.paused ? 'attention' : broker?.connected ? 'running' : 'stopped'}
              />
              {!broker
                ? brokerError
                  ? 'Broker unavailable'
                  : 'Checking broker…'
                : broker.settings.paused
                  ? 'Broker paused'
                  : broker.connected
                    ? `Broker connected · ${broker.accounts.length} ${broker.accounts.length === 1 ? 'account' : 'accounts'}`
                    : 'Broker offline'}
            </span>
            <a
              className="sky-as-hero-link"
              href={agentSettingsHref(agent.key, 'models')}
              onClick={(event) => inPlace(event, () => go('models'))}
            >
              Manage AI →
            </a>
          </footer>
        </section>
      </div>

      {GROUPS.map((group) => (
        <section key={group} className="sky-as-group" aria-label={group}>
          <h3 className="sky-as-group-title">{group}</h3>
          <div className="sky-as-list">
            {ROWS.filter((row) => row.group === group).map((row) => {
              const href = agentSettingsHref(agent.key, row.id)
              const summary = summaryOf(row.id)
              return (
                <a
                  key={row.id}
                  className="sky-as-row"
                  href={href}
                  onClick={(event) => inPlace(event, () => go(row.id))}
                >
                  <span className="sky-as-row-icon" data-tone={row.tone}>
                    <SettingsIcon name={row.icon} />
                  </span>
                  <span className="sky-as-row-copy">
                    <strong>{row.title}</strong>
                    <small>{row.description}</small>
                  </span>
                  <span className="sky-as-row-value">
                    {summary.alert ? (
                      <span className="sky-as-alert-chip">● {summary.alert}</span>
                    ) : (
                      <>
                        {summary.primary && <strong>{summary.primary}</strong>}
                        {summary.secondary && <small>{summary.secondary}</small>}
                      </>
                    )}
                  </span>
                  <SettingsIcon name="chevron" size={15} />
                </a>
              )
            })}
          </div>
        </section>
      ))}
    </div>
  )
}
