import { randomUUID } from 'node:crypto'
import { calendarDirectory } from '#lib/calendar/mod.ts'
import type { CalendarDirectory, CalendarEdit, CalendarGrant } from '#lib/calendar/protocol.ts'
import { googleCalendars } from '#lib/calendar/providers/google.ts'
import type { DiscoverCalendars } from '#lib/calendar/source.ts'
import { KeychainSecretsProvider } from '#lib/secrets/KeychainSecretsProvider.ts'
import { changed, logEvent, policy, savePolicy } from './broker/state.ts'
import { AgentError } from './host.ts'

export const discoverOwnerCalendars: DiscoverCalendars = () => googleCalendars(new KeychainSecretsProvider())()

export async function ownerDirectory(discover: DiscoverCalendars): Promise<CalendarDirectory> {
  try {
    return await calendarDirectory(discover)
  } catch {
    return { calendars: [], warnings: ['Could not load calendars. Check Google in Settings → Connections and retry.'] }
  }
}

// Called under the registration lock. Revocation works even when Google is offline.
export async function calendarGrants(
  local: string,
  registration: string,
  directory: CalendarDirectory,
  edit?: CalendarEdit,
): Promise<CalendarGrant[]> {
  const state = await policy(local, registration)
  const grants = state.calendars ?? []
  if (!edit) return grants
  if (edit.registration !== registration) throw new AgentError(changed)
  const existing = grants.find((g) => g.connection.id === edit.connection)
  if ((existing?.id ?? null) !== edit.previous)
    throw new AgentError('Calendar access changed. Refresh Calendars before editing this permission.')
  const connection =
    edit.access === 'off' ? existing?.connection : directory.calendars.find((c) => c.id === edit.connection)
  if (!connection || (edit.access === 'details' && connection.access !== 'details'))
    throw new AgentError(
      'This calendar or access level is unavailable. Refresh Calendars and check the Google account. Access has not changed.',
    )
  const next = grants.filter((g) => g !== existing)
  const grant = edit.access === 'off' ? undefined : randomUUID()
  if (edit.access !== 'off' && grant) next.push({ id: grant, connection, access: edit.access })
  state.calendars = next
  state.version++
  await savePolicy(local, state)
  await logEvent(
    local,
    'policy',
    'complete',
    'Calendar access · ' + connection.name + ' · ' + connection.account + ' · ' + edit.access,
    undefined,
    {
      actor: 'owner',
      operation: grant ? 'calendar.grant' : 'calendar.revoke',
      target: connection.id,
      permission: edit.access,
      grant,
      previousGrant: existing?.id,
      policyVersion: state.version,
      evidence: 'confirmed',
    },
  )
  return next
}
