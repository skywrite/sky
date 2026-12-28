import { Button, NativeSelect } from '@mantine/core'
import { useEffect, useState } from 'react'
import type { AgentSummary } from '#lib/agents/types.ts'
import type {
  CalendarConnection,
  CalendarDirectory,
  CalendarEdit,
  CalendarGrant,
  CalendarReport,
} from '#lib/calendar/protocol.ts'
import { request } from '../agents/request.ts'
import { inPlace } from '../shell/inPlace.ts'
import { connectionHref } from './settingsRoutes.ts'
import './CalendarList.css'

const labels: Record<string, string> = {
  owner: 'Owner',
  reader: 'Read only',
  writer: 'Editor',
  writerWithoutPrivateAccess: 'Editor without private details',
  freeBusyReader: 'Availability only',
}
type Props = { agent?: AgentSummary; navigate: (to: string) => void }

async function directory(signal: AbortSignal) {
  const response = await fetch('/settings/_api/connections/calendars', { signal, cache: 'no-store' })
  if (!response.ok) throw new Error('Could not load calendars. Check the Google connection and retry.')
  const data: CalendarDirectory = await response.json()
  return { ...data, grants: [] }
}

export function CalendarList({ agent, navigate }: Props) {
  const [report, setReport] = useState<CalendarDirectory & { grants: CalendarGrant[] }>()
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [busy, setBusy] = useState(false)
  const [revision, refresh] = useState(0)
  const path = agent && '/' + agent.key + '/calendars'
  const registration = agent?.registration
  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    setBusy(true)
    setNotice('')
    setError('')
    const get = path ? request<CalendarReport>(path, { signal }) : directory(signal)
    void get
      .then((data) => {
        if (signal.aborted) return
        if (registration && (!('registration' in data) || data.registration !== registration))
          throw new Error('The agent changed. Reopen Resources.')
        setReport(data)
      })
      .catch((e) => {
        if (!signal.aborted) setError(e.message)
      })
      .finally(() => {
        if (!signal.aborted) setBusy(false)
      })
    return () => controller.abort()
  }, [path, registration, revision])

  async function change(connection: CalendarConnection, access: CalendarEdit['access'], current?: CalendarGrant) {
    if (!path || !registration || !report || busy) return
    setError('')
    setNotice('')
    setBusy(true)
    try {
      const edit: CalendarEdit = { registration, connection: connection.id, previous: current?.id ?? null, access }
      const { grants } = await request<{ grants: CalendarGrant[] }>(path, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(edit),
      })
      setReport({ ...report, grants })
      setNotice(
        access === 'off' ? 'Removed access to ' + connection.name + '.' : 'Saved access to ' + connection.name + '.',
      )
    } catch (cause) {
      setError(
        connection.name +
          ' · ' +
          (cause instanceof Error ? cause.message : 'Could not confirm the change. Refresh and try again.'),
      )
    } finally {
      setBusy(false)
    }
  }
  const calendars = report?.calendars ?? []
  const grants = report?.grants ?? []
  const missing = grants.filter((g) => !calendars.some((c) => c.id === g.connection.id))
  const groups = Map.groupBy([...calendars, ...missing.map((g) => g.connection)], (c) => c.provider + ' · ' + c.account)
  const google = connectionHref('google')
  const connect = (
    <a href={google} onClick={(e) => inPlace(e, () => navigate(google))}>
      Connect Google
    </a>
  )
  return (
    <div className="sky-calendar-list">
      <div className="sky-calendar-list-intro">
        <span>
          {agent ? (
            <>
              Choose what {agent.name} can read across past and future events. Both options share the calendar and
              account names. Availability shows busy times. Event details include titles, locations, guests and
              descriptions, and let Heartbeat check upcoming plans. Neither option allows changes.
            </>
          ) : (
            'Calendars are grouped by account. Choose what each agent can read in its Settings → Resources.'
          )}
        </span>
        <Button
          size="sm"
          variant="primary-quiet"
          loading={busy && !report}
          disabled={busy}
          onClick={() => refresh((n) => n + 1)}
        >
          Refresh
        </Button>
      </div>
      {error && <p role="alert">{error}</p>}
      {notice && <p role="status">{notice}</p>}
      {report?.warnings.map((warning) => (
        <p role="alert" key={warning}>
          {warning} {connect}
        </p>
      ))}
      {!report && !error && <p role="status">Loading calendars…</p>}
      {report && !groups.size && !report.warnings.length && <p>{connect} to see your calendars here.</p>}
      {[...groups].map(([account, rows]) => (
        <section key={account} aria-label={account}>
          <h3>{account}</h3>
          {rows.map((c) => {
            const grant = grants.find((g) => g.connection.id === c.id)
            const unavailable = missing.some((g) => g.connection.id === c.id)
            const limited = c.access === 'availability'
            const other = calendars.filter((item) => item.calendarId === c.calendarId && item.id !== c.id)
            const suffix = rows.some((item) => item.name === c.name && item.id !== c.id) ? ' · ' + c.id.slice(0, 6) : ''
            const data = [
              { value: 'off', label: 'Off' },
              { value: 'availability', label: 'Availability' },
            ]
            if (!limited) data.push({ value: 'details', label: 'Event details' })
            return (
              <div key={c.id} className="sky-calendar-list-row">
                <div className="sky-calendar-list-text">
                  <div>
                    <span className="sky-calendar-list-dot" style={{ backgroundColor: c.color }} />
                    {c.name}
                    {suffix}
                  </div>
                  <div>
                    {[c.primary && 'Primary', labels[c.role] ?? c.role, c.timezone].filter(Boolean).join(' · ')}
                  </div>
                  {other.length > 0 && <div>Also connected through {other.map((item) => item.account).join(', ')}</div>}
                  {unavailable && <div>Unavailable. Reconnect the account or remove this permission.</div>}
                  {limited && grant?.access === 'details' && (
                    <div>
                      Google now limits this calendar to availability. Remove access to retire the previous grant.
                    </div>
                  )}
                </div>
                {agent &&
                  (unavailable || (limited && grant?.access === 'details') ? (
                    <Button size="sm" disabled={busy} onClick={() => void change(c, 'off', grant)}>
                      Remove access
                    </Button>
                  ) : (
                    <NativeSelect
                      size="sm"
                      aria-label={c.name + suffix + ' access through ' + c.account}
                      disabled={busy}
                      data={data}
                      value={grant?.access ?? 'off'}
                      onChange={(event) => void change(c, event.currentTarget.value as CalendarEdit['access'], grant)}
                    />
                  ))}
              </div>
            )
          })}
        </section>
      ))}
    </div>
  )
}
