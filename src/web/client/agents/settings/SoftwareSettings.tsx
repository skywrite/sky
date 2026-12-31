import { Button, Group, SegmentedControl, Switch, TextInput } from '@mantine/core'
import { useMediaQuery } from '@mantine/hooks'
import { useState } from 'react'
import {
  pendingReviews,
  type Entry,
  type Settings as SoftwarePolicy,
  type SoftwareCommand,
  type SoftwareReport,
} from '#lib/agents/software/policy.ts'
import type { AgentSummary } from '#lib/agents/types.ts'
import { Maintenance } from '../Maintenance.tsx'

const time = new Intl.DateTimeFormat('sv-SE', {
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
})

const entryLabel = (item: Entry) =>
  item.kind === 'install'
    ? item.packages.join(', ') || 'Invalid request'
    : item.kind === 'tools'
      ? 'Portable tools'
      : item.kind === 'weekly'
        ? 'System updates'
        : 'Security updates'

const INSTALL_CHOICES = [
  { value: 'automatic', label: 'Automatic' },
  { value: 'ask', label: 'Ask before installing' },
  { value: 'off', label: 'Disabled' },
]

function Changes({ item }: { item: Entry }) {
  if (!item.changes.length) return null
  return (
    <details style={{ marginTop: 8 }}>
      <summary style={{ cursor: 'pointer', fontSize: 14.5, color: 'var(--sky-text-2)' }}>
        {item.changes.length} {item.status === 'complete' ? '' : 'proposed '}package{' '}
        {item.changes.length === 1 ? 'change' : 'changes'}
      </summary>
      <ul className="sky-as-pkg-list" style={{ maxHeight: '12rem' }}>
        {item.changes.map((pkg) => (
          <li key={pkg.name}>
            <span>{pkg.name}</span>
            <code className="sky-as-code">
              {pkg.previous && pkg.previous + ' → '}
              {pkg.version}
            </code>
          </li>
        ))}
      </ul>
    </details>
  )
}

export function SoftwareSettings({
  agent,
  ready,
  notebook,
  status,
  error,
  saveError,
  saving,
  send,
  reload,
  navigate,
}: {
  agent: AgentSummary
  ready: boolean
  notebook?: string
  status?: SoftwareReport
  error: string
  saveError: string
  saving: boolean
  send: (command: SoftwareCommand, toastText?: string) => Promise<boolean>
  reload: () => void
  navigate: (to: string) => void
}) {
  const [query, setQuery] = useState('')
  const phone = useMediaQuery('(max-width: 650px)', undefined, { getInitialValueInEffect: false })

  const { registration } = agent
  const busy = saving || Boolean(status?.running) || Boolean(error)
  const online = ready
  const inventory = status?.inventory
  const versions = status?.versions
  const pending = pendingReviews(status?.history ?? [])
  const latest = status?.history[0]
  const tools = status?.tools ?? []
  const packages = [
    ...tools.map((pkg) => ({ ...pkg, source: 'Flox' })),
    ...(inventory?.installed ?? []).map((pkg) => ({ ...pkg, source: 'Ubuntu' })),
  ]
  const filteredPackages = packages.filter((pkg) => pkg.name.toLowerCase().includes(query.toLowerCase().trim()))

  const updatePolicy = (patch: Partial<SoftwarePolicy>, toastText: string) => {
    if (!status) return
    void send({ action: 'settings', registration, settings: { ...status.settings, ...patch } }, toastText)
  }

  return (
    <section className="sky-as-pane" aria-label="Software & Updates">
      <div className="sky-as-pane-head">
        <div>
          <h2>Software &amp; Updates</h2>
          <p>Manage portable tools, Ubuntu packages and VM maintenance.</p>
        </div>
        {status && (
          <span className="sky-as-status">
            <span className="sky-as-dot" data-tone={status.connected ? 'running' : online ? 'attention' : 'stopped'} />
            {status.connected ? 'Connected' : online ? 'Connecting…' : 'Offline'}
          </span>
        )}
      </div>

      {agent.maintenance?.length ? (
        <Maintenance agent={agent} ready={ready} navigate={navigate} notebook={ready ? notebook : undefined} />
      ) : null}

      {error && (
        <p role="alert">
          {error}{' '}
          <Button size="sm" onClick={reload}>
            Retry
          </Button>
        </p>
      )}
      {!status && !error && <p role="status">Loading software…</p>}

      {status && (
        <>
          {pending.map((item) => (
            <div key={item.id} className="sky-as-review-card">
              <h3>Review · {entryLabel(item)}</h3>
              <span className="sky-as-chip">{item.source === 'flox' ? 'Flox' : 'Ubuntu'}</span>
              {item.lockDigest && (
                <code className="sky-as-code" title={item.lockDigest}>
                  Lock {item.lockDigest.slice(0, 12)}
                </code>
              )}
              <p>{item.message}</p>
              <Changes item={item} />
              <Group mt="md">
                <Button
                  variant="primary"
                  size="sm"
                  disabled={busy || !online || (item.kind === 'install' && status.settings.install === 'off')}
                  onClick={() =>
                    void send({ action: 'approve', registration, id: item.id }, 'Package change approved.')
                  }
                >
                  Approve once
                </Button>
                <Button
                  size="sm"
                  disabled={busy}
                  onClick={() =>
                    void send({ action: 'decline', registration, id: item.id }, 'Package request declined.')
                  }
                >
                  Decline
                </Button>
              </Group>
            </div>
          ))}

          <div className="sky-as-block">
            <div className="sky-as-block-head">Package Policy</div>
            <div className="sky-as-block-pad">
              <div className="sky-as-set-row" data-stack="true">
                <div className="sky-as-set-label" style={{ marginBottom: 8 }}>
                  Package installation
                </div>
                <SegmentedControl
                  fullWidth
                  orientation={phone ? 'vertical' : 'horizontal'}
                  aria-label="Package installation"
                  disabled={busy}
                  value={status.settings.install}
                  onChange={(value) =>
                    updatePolicy({ install: value as SoftwarePolicy['install'] }, 'Updated package policy.')
                  }
                  data={INSTALL_CHOICES}
                />
                <p className="sky-as-set-sub" style={{ marginTop: 10 }}>
                  {status.settings.install === 'automatic'
                    ? agent.name +
                      ' can install portable tools through Flox and system packages from Ubuntu. Protected changes need review.'
                    : status.settings.install === 'ask'
                      ? 'Review the packages and dependencies here before installation.'
                      : 'New package requests are blocked. Existing software stays installed.'}
                </p>
              </div>

              <div className="sky-as-set-row">
                <div className="sky-as-set-txt">
                  <div className="sky-as-set-label">Automatic maintenance</div>
                  <div className="sky-as-set-sub">
                    {status.settings.maintenance
                      ? 'Ubuntu security checks run daily. Other Ubuntu updates, Flox updates and cleanup run weekly while the agent is idle.'
                      : 'Automatic updates are paused.'}{' '}
                    A manual check also installs eligible updates.
                  </div>
                </div>
                <div className="sky-as-set-ctl">
                  <Switch
                    aria-label="Automatic maintenance"
                    checked={status.settings.maintenance}
                    disabled={busy}
                    onChange={(event) =>
                      updatePolicy(
                        { maintenance: event.currentTarget.checked },
                        event.currentTarget.checked
                          ? 'Automatic maintenance turned on.'
                          : 'Automatic maintenance paused.',
                      )
                    }
                  />
                </div>
              </div>

              <div className="sky-as-set-row">
                <div className="sky-as-set-txt">
                  <div className="sky-as-set-label">Ubuntu update check</div>
                  <div className="sky-as-set-sub">
                    {status.daily ? 'Last successful check · ' + time.format(status.daily) : 'No successful check yet'}
                    {!online && `. Start ${agent.name} to install packages or check for updates.`}
                  </div>
                </div>
                <div className="sky-as-set-ctl">
                  <Button
                    size="sm"
                    disabled={busy || !online}
                    onClick={() => void send({ action: 'check', registration })}
                  >
                    Check for updates now
                  </Button>
                </div>
              </div>

              <div className="sky-as-set-row">
                <div className="sky-as-set-txt">
                  <div className="sky-as-set-label">Portable Tools</div>
                  <div className="sky-as-set-sub">
                    {status.toolsChecked
                      ? 'Last Flox check · ' + time.format(status.toolsChecked)
                      : 'Set up or check Flox while the agent is idle. Existing Ubuntu packages stay installed.'}
                  </div>
                </div>
                <div className="sky-as-set-ctl">
                  <Button
                    size="sm"
                    disabled={busy || !online}
                    onClick={() => void send({ action: 'tools', registration })}
                  >
                    Check portable tools
                  </Button>
                </div>
              </div>
              <div className="sky-as-set-row">
                <div className="sky-as-set-txt">
                  <div className="sky-as-set-label">Sky App Updates</div>
                  {status.waitingForApp && (
                    <div className="sky-as-set-sub" role="status">
                      Update ready. Waiting until you finish using {status.waitingForApp}.
                    </div>
                  )}
                  <div className="sky-as-set-sub">
                    {inventory
                      ? `Linux ${inventory.kernel} · ${(inventory.freeKiB / 1048576).toFixed(1)} GiB free` +
                        (versions ? ` · SmolVM ${versions.smolvm}` : '')
                      : 'Check for Sky updates inside the agent’s notebook.'}
                  </div>
                </div>
                <div className="sky-as-set-ctl">
                  {ready && notebook && (
                    <Button
                      size="sm"
                      component="a"
                      href={notebook + 'settings/about'}
                      target="_blank"
                      rel="noopener noreferrer"
                    >
                      Open About Sky ↗
                    </Button>
                  )}
                </div>
              </div>

              {status.running && (
                <p role="status" className="sky-as-block-note" style={{ marginTop: 10, marginBottom: 0 }}>
                  {status.running}…
                </p>
              )}
              {saveError && <p role="alert">{saveError}</p>}
              {latest?.status === 'failed' && (
                <p role="alert">
                  {entryLabel(latest)} · {latest.message}
                </p>
              )}
              {versions?.available && versions.available !== versions.smolvm && (
                <p className="sky-as-block-note" style={{ marginTop: 10, marginBottom: 0 }}>
                  Latest SmolVM release · {versions.available}. Review the host update on your Mac.
                </p>
              )}
              {versions?.kernel && versions.kernel !== inventory?.kernel && (
                <p className="sky-as-block-note" style={{ marginTop: 8, marginBottom: 0 }}>
                  The latest SmolVM bundles Linux {versions.kernel}. The VM uses the kernel supplied by SmolVM.
                </p>
              )}
              {versions?.issue && (
                <p className="sky-as-block-note" style={{ marginTop: 8, marginBottom: 0 }}>
                  {versions.issue}
                </p>
              )}
            </div>
          </div>

          <div className="sky-as-block">
            <div className="sky-as-block-head">
              <span>Installed Packages</span>
              {inventory && (
                <span className="sky-as-chip">
                  {packages.length} · {(inventory.freeKiB / 1048576).toFixed(1)} GiB free
                </span>
              )}
            </div>
            <div className="sky-as-block-pad">
              {inventory || tools.length ? (
                <>
                  <TextInput
                    aria-label="Filter packages"
                    placeholder="Find a package"
                    value={query}
                    onChange={(event) => setQuery(event.currentTarget.value)}
                  />
                  {filteredPackages?.length ? (
                    <ul className="sky-as-pkg-list">
                      {filteredPackages.map((pkg) => (
                        <li key={pkg.source + pkg.name}>
                          <span>
                            {pkg.name} <small>{pkg.source}</small>
                          </span>
                          <code className="sky-as-code">{pkg.version}</code>
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <p className="sky-as-block-note" style={{ marginTop: 12, marginBottom: 0 }}>
                      No matching packages.
                    </p>
                  )}
                </>
              ) : (
                <p className="sky-as-block-note" style={{ marginBottom: 0 }}>
                  Run a check to see installed packages and versions.
                </p>
              )}
            </div>
          </div>

          <div className="sky-as-block">
            <div className="sky-as-block-head">Software History</div>
            <div className="sky-as-block-pad">
              {!status.history.length ? (
                <p className="sky-as-block-note" style={{ marginBottom: 0 }}>
                  Installations, reviews, and update checks will appear here.
                </p>
              ) : (
                status.history.map((item) => (
                  <div key={item.id} className="sky-as-set-row" data-stack="true">
                    <div className="sky-as-set-label">
                      <span>{entryLabel(item)}</span>
                      <span className="sky-as-chip">{item.source === 'flox' ? 'Flox' : 'Ubuntu'}</span>
                      <span
                        className="sky-as-chip"
                        data-tone={
                          item.status === 'complete'
                            ? 'green'
                            : item.status === 'review' || item.status === 'failed'
                              ? 'amber'
                              : undefined
                        }
                      >
                        {item.status}
                      </span>
                      {item.reviewed && <span className="sky-as-chip">Owner decision</span>}
                    </div>
                    <div className="sky-as-set-sub">
                      {time.format(item.at)} · {item.message}
                    </div>
                    <Changes item={item} />
                  </div>
                ))
              )}
            </div>
          </div>
        </>
      )}
    </section>
  )
}
