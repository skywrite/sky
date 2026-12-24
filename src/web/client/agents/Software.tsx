import { Button, Group, Select, Switch, TextInput } from '@mantine/core'
import { useEffect, useState } from 'react'
import {
  pendingReviews,
  type Entry,
  type Settings,
  type SoftwareCommand,
  type SoftwareReport,
} from '#lib/agents/software/policy.ts'
import type { AgentSummary } from '#lib/agents/types.ts'
import { request } from './request.ts'
import './Software.css'

const time = new Intl.DateTimeFormat('sv-SE', {
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
})
const label = (item: Entry) =>
  item.kind === 'install'
    ? item.packages.join(', ') || 'Invalid request'
    : item.kind === 'weekly'
      ? 'System updates'
      : 'Security updates'
const choices = [
  { value: 'automatic', label: 'Automatic · Ubuntu packages' },
  { value: 'ask', label: 'Ask before installing' },
  { value: 'off', label: 'Disabled' },
]

function Changes({ item }: { item: Entry }) {
  if (!item.changes.length) return null
  return (
    <details>
      <summary>
        {item.changes.length} {item.status === 'complete' ? '' : 'proposed '}package{' '}
        {item.changes.length === 1 ? 'change' : 'changes'}
      </summary>
      <ul>
        {item.changes.map((p) => (
          <li key={p.name}>
            {p.name}{' '}
            <code>
              {p.previous && p.previous + ' → '}
              {p.version}
            </code>
          </li>
        ))}
      </ul>
    </details>
  )
}

export function Software({ agent }: { agent: AgentSummary }) {
  const path = '/' + agent.key + '/software'
  const [status, setStatus] = useState<SoftwareReport>()
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [saveError, setSaveError] = useState('')
  const [query, setQuery] = useState('')
  const [revision, reload] = useState(0)
  useEffect(() => {
    if (saving) return
    const controller = new AbortController()
    let timer: number
    async function refresh() {
      try {
        const result = await request<SoftwareReport>(path, { signal: controller.signal })
        if (controller.signal.aborted) return
        if (result.registration !== agent.registration)
          throw new Error('This agent has changed. Refresh the profile before managing software.')
        setStatus(result)
        setError('')
        timer = window.setTimeout(refresh, result.running ? 2000 : 15000)
      } catch (err) {
        if (!controller.signal.aborted)
          setError(err instanceof Error ? err.message : 'Could not read software history.')
      }
    }
    void refresh()
    return () => {
      controller.abort()
      window.clearTimeout(timer)
    }
  }, [path, agent.registration, saving, revision])

  async function send(command: SoftwareCommand) {
    if (saving) return
    setSaving(true)
    setSaveError('')
    try {
      setStatus(
        await request<SoftwareReport>(path, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(command),
        }),
      )
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : 'Could not update software. Check the agent and retry.')
    } finally {
      setSaving(false)
    }
  }
  const { registration } = agent
  const busy = saving || !!status?.running || !!error
  const online = agent.status === 'running' || agent.status === 'degraded'
  const settings = (change: Partial<Settings>) =>
    status && void send({ action: 'settings', registration, settings: { ...status.settings, ...change } })
  const inventory = status?.inventory
  const versions = status?.versions
  const pending = pendingReviews(status?.history ?? [])
  const result = inventory?.installed.filter((p) => p.name.includes(query.toLowerCase().trim()))
  const latest = status?.history[0]
  return (
    <section className="sky-agent-info sky-agent-software" aria-label="Software">
      <Group justify="space-between">
        <h2>Software</h2>
        {status && <span>{status.connected ? 'Connected' : online ? 'Connecting…' : 'Offline'}</span>}
      </Group>
      {!status && !error && <p>Loading software…</p>}
      {error && (
        <p role="alert">
          {error} <Button onClick={() => reload((v) => v + 1)}>Retry</Button>
        </p>
      )}
      {status && (
        <>
          <Select
            mt="md"
            label="Package installation"
            data={choices}
            value={status.settings.install}
            allowDeselect={false}
            disabled={busy}
            onChange={(value) => value && settings({ install: value as Settings['install'] })}
          />
          <p>
            {status.settings.install === 'automatic'
              ? agent.name +
                ' can install packages and dependencies from signed Ubuntu repositories. Changes to protected system components need review.'
              : status.settings.install === 'ask'
                ? 'Review the packages and dependencies here before installation.'
                : 'New package requests are blocked. Existing software stays installed.'}
          </p>
          <Switch
            mt="lg"
            label="Automatic maintenance"
            checked={status.settings.maintenance}
            disabled={busy}
            onChange={(event) => settings({ maintenance: event.currentTarget.checked })}
          />
          <p>
            {status.settings.maintenance
              ? 'Security updates run daily. Other Ubuntu updates and cache cleanup run weekly while the agent is idle.'
              : 'Automatic updates are paused.'}{' '}
            A manual check also installs eligible updates.
          </p>
          <Group justify="space-between" mt="md">
            <span>
              {status.daily ? 'Last successful check · ' + time.format(status.daily) : 'No successful check yet'}
            </span>
            <Button onClick={() => void send({ action: 'check', registration })} disabled={busy || !online}>
              Check for updates now
            </Button>
          </Group>
          {!online && <p>Start {agent.name} to install packages or check for updates.</p>}
          {status.running && <p role="status">{status.running}…</p>}
          {saveError && <p role="alert">{saveError}</p>}
          {latest?.status === 'failed' && (
            <p role="alert">
              {label(latest)} · {latest.message}
            </p>
          )}
          {inventory && (
            <p>
              Linux {inventory.kernel} · {(inventory.freeKiB / 1048576).toFixed(1)} GiB free
              {versions && ' · SmolVM ' + versions.smolvm}
            </p>
          )}
          {versions?.available && versions.available !== versions.smolvm && (
            <p>Latest SmolVM release · {versions.available}. Review the host update on your Mac.</p>
          )}
          {versions?.kernel && versions.kernel !== inventory?.kernel && (
            <p>The latest SmolVM bundles Linux {versions.kernel}. The VM uses the kernel supplied by SmolVM.</p>
          )}
          {versions?.issue && <p>{versions.issue}</p>}
          {pending.map((item) => (
            <div key={item.id} className="sky-software-review">
              <strong>Review · {label(item)}</strong>
              <p>{item.message}</p>
              <Changes item={item} />
              <Group mt="sm">
                <Button
                  variant="primary"
                  disabled={busy || !online || (item.kind === 'install' && status.settings.install === 'off')}
                  onClick={() => void send({ action: 'approve', registration, id: item.id })}
                >
                  Approve once
                </Button>
                <Button disabled={busy} onClick={() => void send({ action: 'decline', registration, id: item.id })}>
                  Decline
                </Button>
              </Group>
            </div>
          ))}
          <details>
            <summary>Installed Packages{inventory ? ' · ' + inventory.installed.length : ''}</summary>
            {inventory ? (
              <>
                <TextInput
                  mt="sm"
                  aria-label="Filter packages"
                  placeholder="Find a package"
                  value={query}
                  onChange={(e) => setQuery(e.currentTarget.value)}
                />
                {result?.length ? (
                  <ul>
                    {result.map((pkg) => (
                      <li key={pkg.name}>
                        {pkg.name} <code>{pkg.version}</code>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p>No matching packages.</p>
                )}
              </>
            ) : (
              <p>Run a check to see installed packages and versions.</p>
            )}
          </details>
          <details>
            <summary>Software History</summary>
            {!status.history.length && <p>Installations, reviews and update checks will appear here.</p>}
            {status.history.map((item) => (
              <div key={item.id} className="sky-software-event">
                <strong>{label(item)}</strong>
                <p>
                  {time.format(item.at)} · {item.status}
                  {item.reviewed && ' · Owner decision'}
                </p>
                <p>{item.message}</p>
                <Changes item={item} />
              </div>
            ))}
          </details>
        </>
      )}
    </section>
  )
}
