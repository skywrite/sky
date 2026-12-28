import { CALENDAR_API_URL, getEvent, hasCalendarScope, listEvents } from '#lib/google/calendar.ts'
import { GoogleClient } from '#lib/google/client.ts'
import { GOOGLE_USERINFO_URL } from '#lib/google/oauth.ts'
import { listAccountEmails, loadAccountClient, loadAccountTokens } from '#lib/google/tokens.ts'
import type { SecretsProvider } from '#lib/secrets/SecretsProvider.ts'
import type { Interval } from '../protocol.ts'
import { calendarKeys, type CalendarSource, type DiscoverCalendars } from '../source.ts'

type Entry = {
  id: string
  summary: string
  summaryOverride?: string
  primary?: boolean
  accessRole: string
  backgroundColor?: string
  timeZone: string
  deleted?: boolean
}

/** Booking and edits only consider owned calendars. Discovery also includes subscriptions and shared calendars. */
export async function googleCalendarList(client: GoogleClient, scope: 'owned' | 'all') {
  const entries: Entry[] = []
  let token: string | undefined
  do {
    const url = new URL(CALENDAR_API_URL + '/users/me/calendarList')
    if (scope === 'owned') url.searchParams.set('minAccessRole', 'owner')
    else url.searchParams.set('showHidden', 'true')
    url.searchParams.set('maxResults', '250')
    if (token) url.searchParams.set('pageToken', token)
    const page = await client.getJson<{ items?: Entry[]; nextPageToken?: string }>(url.toString())
    for (const entry of page.items ?? []) if (entry.id && !entry.deleted) entries.push(entry)
    token = page.nextPageToken
  } while (token)
  return entries
}

export async function googleSources(client: GoogleClient): Promise<CalendarSource[]> {
  // A Keychain entry is looked up by email. Bind grants to the authenticated account,
  // so a new login using a recycled address cannot inherit the old login's access.
  const { sub, email } = await client.getJson<{ sub?: string; email?: string }>(GOOGLE_USERINFO_URL)
  if (!sub || email?.toLowerCase() !== client.email.toLowerCase()) throw new Error('Verify the Google account.')
  const entries = await googleCalendarList(client, 'all')
  return entries.flatMap((entry): CalendarSource[] => {
    const { id, accessRole: role } = entry
    if (!['reader', 'writer', 'writerWithoutPrivateAccess', 'owner', 'freeBusyReader'].includes(role)) return []
    return [
      {
        info: {
          ...calendarKeys('google', sub, id),
          provider: 'Google',
          account: client.email,
          name: entry.summaryOverride || entry.summary || 'Untitled calendar',
          role,
          ...(entry.backgroundColor &&
            /^#[a-f0-9]{6}$/i.test(entry.backgroundColor) && { color: entry.backgroundColor }),
          primary: entry.primary === true,
          timezone: entry.timeZone || 'UTC',
          access: role === 'freeBusyReader' ? 'availability' : 'details',
        },
        search: (bounds, query) => listEvents(client, { ...bounds, calendarId: id, query }),
        read: (event) => getEvent(client, id, event),
        async busy(bounds) {
          const response = await client.postJson<{
            calendars?: Record<string, { busy?: Interval[]; errors?: unknown[] }>
          }>(CALENDAR_API_URL + '/freeBusy', { ...bounds, items: [{ id }] })
          const result = response.calendars?.[id]
          if (!result?.busy || result.errors?.length) throw new Error('Calendar availability is incomplete.')
          return result.busy
        },
      },
    ]
  })
}

export function googleCalendars(secrets: SecretsProvider): DiscoverCalendars {
  return async () => {
    const sources: CalendarSource[] = []
    const warnings: string[] = []
    const emails = await listAccountEmails(secrets)
    await Promise.all(
      emails.map(async (email) => {
        try {
          const tokens = await loadAccountTokens(secrets, email)
          const client = await loadAccountClient(secrets, email)
          if (!tokens || !hasCalendarScope(tokens) || !client) throw new Error('Missing connection.')
          sources.push(...(await googleSources(new GoogleClient({ email, client, secrets }))))
        } catch {
          warnings.push(
            'Could not read calendars for ' + email + '. Retry or reconnect Google in Settings → Connections.',
          )
        }
      }),
    )
    sources.sort(
      ({ info: a }, { info: b }) =>
        a.account.localeCompare(b.account) ||
        Number(b.primary) - Number(a.primary) ||
        a.name.localeCompare(b.name) ||
        a.id.localeCompare(b.id),
    )
    return { sources, warnings: warnings.sort() }
  }
}
