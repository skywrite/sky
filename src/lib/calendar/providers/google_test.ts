import { GoogleClient } from '#lib/google/client.ts'
import { GOOGLE_USERINFO_URL } from '#lib/google/oauth.ts'
import { saveAccountTokens } from '#lib/google/tokens.ts'
import { TestSecretsProvider } from '#lib/secrets/TestSecretsProvider.ts'
import { assert, test } from '#test'
import { googleSources } from './google.ts'

test('Google discovery follows all calendar pages and separates identity, labels and provider rights', async () => {
  const secrets = new TestSecretsProvider()
  const urls: URL[] = []
  const bodies: unknown[] = []
  const shared = {
    id: 'shared@example.com',
    summary: 'Atlas',
    summaryOverride: 'My trips',
    accessRole: 'reader',
    timeZone: 'UTC',
    backgroundColor: '#99aabb',
  }
  async function account(email: string, sub: string) {
    await saveAccountTokens(secrets, email, { accessToken: 'at', refreshToken: 'rt', scopes: [] })
    const client = new GoogleClient({
      secrets,
      email,
      client: { clientId: 'sample', clientSecret: 'example' },
      fetchFn: (async (request: unknown, init: RequestInit) => {
        const url = new URL(String(request))
        urls.push(url)
        if (url.href === GOOGLE_USERINFO_URL) return Response.json({ email, sub })
        if (url.pathname.endsWith('/freeBusy')) {
          bodies.push(JSON.parse(String(init.body)))
          return Response.json({ calendars: { [shared.id]: { busy: [] } } })
        }
        if (url.pathname.endsWith('/events')) {
          return Response.json({
            items: [
              {
                id: 'one',
                summary: 'Travel',
                start: { dateTime: '2030-04-05T09:00:00Z', timeZone: 'UTC' },
                end: { dateTime: '2030-04-05T15:00:00+02:00', timeZone: 'Europe/Paris' },
              },
            ],
          })
        }
        if (url.searchParams.get('pageToken'))
          return Response.json({
            items: [
              shared,
              { ...shared, id: 'room', accessRole: 'freeBusyReader' },
              { ...shared, id: 'old', deleted: true },
              { ...shared, id: 'blocked', accessRole: 'none' },
            ],
          })
        return Response.json({
          items: [{ id: email, summary: 'Main', primary: true, accessRole: 'owner', timeZone: 'UTC' }],
          nextPageToken: 'more',
        })
      }) as typeof fetch,
    })
    return googleSources(client)
  }
  const first = await account('jane@example.com', 'one')
  const another = await account('sam@example.com', 'two')
  const renamed = await account('new@example.com', 'one')
  const replacement = await account('jane@example.com', 'three')
  const bounds = { timeMin: '2030-04-05T00:00:00Z', timeMax: '2030-04-06T00:00:00Z' }
  const found = await first[1].search(bounds, 'Travel')
  await first[1].busy(bounds)
  assert({
    given: 'a primary, a shared calendar, a busy-only room, renamed and recycled accounts',
    should:
      'use the authenticated subject for grants, retain provider metadata and call each exact calendar by its native ID',
    actual: [
      first.map((s) => [s.info.name, s.info.access, s.info.primary]),
      first[1].info.color,
      first[1].info.id !== another[1].info.id,
      first[1].info.calendarId === another[1].info.calendarId,
      first[1].info.id === renamed[1].info.id,
      first[1].info.id !== replacement[1].info.id,
      urls[1].searchParams.get('showHidden'),
      urls[2].searchParams.get('pageToken'),
      urls.at(-2)?.pathname,
      urls.at(-2)?.searchParams.get('q'),
      found[0].endTimezone,
      bodies,
    ],
    expected: [
      [
        ['Main', 'details', true],
        ['My trips', 'details', false],
        ['My trips', 'availability', false],
      ],
      '#99aabb',
      true,
      true,
      true,
      true,
      'true',
      'more',
      '/calendar/v3/calendars/shared%40example.com/events',
      'Travel',
      'Europe/Paris',
      [{ ...bounds, items: [{ id: shared.id }] }],
    ],
  })
})
