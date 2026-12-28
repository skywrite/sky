import { assert, test } from '#test'
import type { CalendarEvent } from './event.ts'
import { CalendarError, queryCalendars } from './mod.ts'
import { calendarAction, type CalendarGrant } from './protocol.ts'
import { calendarKeys, type CalendarSource } from './source.ts'
import { calendarTools } from './tools.ts'

const range = { from: '2030-03-10', through: '2030-03-10', timezone: 'America/New_York' }
const flight: CalendarEvent = {
  id: 'leg-1',
  account: 'jane@example.com',
  title: 'Flight AB123',
  status: 'confirmed',
  eventType: 'fromGmail',
  attendees: [],
  allDay: false,
  transparency: 'transparent',
  timezone: 'America/New_York',
  endTimezone: 'America/Los_Angeles',
  start: '2030-03-10T09:15:00-04:00',
  end: '2030-03-10T12:45:00-07:00',
  htmlLink: 'https://example.com/event',
  description: 'Check in at the counter.',
}

function source(subject: string, events: CalendarEvent[] = [flight]): CalendarSource {
  return {
    info: {
      ...calendarKeys('google', subject, 'shared'),
      name: 'Travel',
      provider: 'Google',
      account: subject + '@example.com',
      role: 'reader',
      timezone: 'UTC',
      primary: false,
      access: 'details',
    },
    search: async () => events,
    read: async (id) => events.find((e) => e.id === id)!,
    busy: async () => [],
  }
}
const discover =
  (...sources: CalendarSource[]) =>
  async () => ({ sources, warnings: [] })
const search = { op: 'calendar.search' as const, ...range }

test('Calendar search reconciles shared copies and preserves conflicting flights and endpoint zones', async () => {
  const first = source('jane', [flight, { ...flight, id: 'leg-2', start: '2030-03-10T09:20:00-04:00' }])
  const second = source('sam')
  const list = discover(first, second)
  const { events } = await queryCalendars(list, search)
  const { event } = await queryCalendars(list, {
    op: 'calendar.read',
    calendar: events![0].calendar,
    event: events![0].event,
  })
  assert({
    given: 'two free flights with different times and a copy of the first shared with another account',
    should: 'preserve both candidate times, identify shared copies, and keep the arrival zone when opening the event',
    actual: [
      events?.map((e) => [e.event, e.busy, e.possibleDuplicate]),
      events?.[0].alsoOn,
      events?.[0].end,
      events?.[0].url,
      event?.start,
      event?.end,
      event?.description,
    ],
    expected: [
      [
        ['leg-1', false, true],
        ['leg-2', false, true],
      ],
      [second.info.id],
      '2030-03-10T15:45:00-04:00',
      flight.htmlLink,
      flight.start,
      flight.end,
      flight.description,
    ],
  })
})

test('Calendar search uses local days, exclusive ends and distinct recurring instances', async () => {
  const allDay = { ...flight, allDay: true, id: 'holiday', start: range.from, end: '2030-03-11' }
  const overnight = {
    ...flight,
    id: 'night',
    iCalUid: 'series',
    start: '2030-03-09T22:30:00-05:00',
    end: '2030-03-10T01:15:00-05:00',
  }
  const today = { ...flight, iCalUid: 'series' }
  const input = source('jane', [
    today,
    overnight,
    allDay,
    { ...allDay, id: 'yesterday', start: '2030-03-09', end: range.from },
    { ...flight, id: 'skipped', status: 'cancelled' },
    { ...flight, id: 'later', start: '2030-03-11T00:00:00-04:00', end: '2030-03-11T01:00:00-04:00' },
  ])
  const copy = source('sam', [{ ...today, id: 'copy' }])
  copy.info.calendarId = 'f'.repeat(32)
  const { events } = await queryCalendars(discover(input, copy), search)
  assert({
    given: 'an overnight occurrence, a floating date and a second occurrence copied to a different calendar',
    should: 'include only events overlapping today and collapse matching instances by calendar UID and interval',
    actual: [events?.map((e) => e.event), events?.[1].end, events?.[2].alsoOn],
    expected: [['night', 'holiday', 'leg-1'], '2030-03-11', [copy.info.id]],
  })
})

test('Calendar tools support unbounded history with bounded ranges and pages', async () => {
  const sample = source(
    'jane',
    Array.from({ length: 41 }, (_, i) => ({ ...flight, id: 'x' + i })),
  )
  const list = discover(sample)
  const input = { ...search, through: '2032-04-10' }
  const first = await queryCalendars(list, input)
  const second = await queryCalendars(list, { ...input, ...first.next })
  const later = await queryCalendars(list, { ...input, ...second.next })
  const earlier = await queryCalendars(list, { ...input, from: '1999-01-01' })
  const tools = calendarTools((action) => queryCalendars(list, action))
  const viaTool = await tools.calendar_search.execute!(range, {
    toolCallId: 'sample',
    messages: [],
    context: {},
  })
  assert({
    given: 'more than one page of results and a multi-year request',
    should: 'continue by offset then date and offer exactly four read operations',
    actual: [
      first.events?.length,
      first.next,
      second.events?.length,
      second.next,
      later.events?.length,
      earlier.from,
      Object.keys(tools),
      JSON.stringify(viaTool) === JSON.stringify(await queryCalendars(list, search)),
    ],
    expected: [
      40,
      { from: range.from, offset: 40 },
      1,
      { from: '2030-04-10' },
      0,
      '1999-01-01',
      ['calendar_list', 'calendar_search', 'calendar_read', 'calendar_availability'],
      true,
    ],
  })
})

test('Availability never loads event details and never infers openings from incomplete data', async () => {
  let reads = 0
  const first = source('jane')
  const other = source('sam')
  const grant: CalendarGrant = { id: 'test', access: 'availability', connection: first.info }
  first.read = async () => {
    reads++
    return flight
  }
  first.search = async () => {
    reads++
    return [flight]
  }
  first.busy = async () => [{ start: '2030-03-10T05:00:00Z', end: '2030-03-10T07:00:00Z' }]
  other.busy = async () => [{ start: '2030-03-10T06:40:00Z', end: '2030-03-10T07:45:00Z' }]
  const list = discover(first, other)
  const request = { ...range, op: 'calendar.availability' as const }
  const hidden = await queryCalendars(list, search, [grant])
  const blocked = await queryCalendars(list, { op: 'calendar.read', calendar: first.info.id, event: flight.id }, [
    grant,
  ]).catch((e) => e instanceof CalendarError)
  const own = await queryCalendars(list, request, [grant])
  const combined = await queryCalendars(list, request)
  other.busy = async () => {
    throw new Error('sensitive upstream response')
  }
  const partial = await queryCalendars(list, request)
  const denied = await queryCalendars(list, request, [])
  assert({
    given: 'a busy-only grant, two overlapping intervals across a 23-hour day, then a failing calendar',
    should: 'guard details, merge by instant and withhold any unverified openings',
    actual: [
      reads,
      hidden.events,
      hidden.warnings.length,
      blocked,
      own.calendars.length,
      own.busy?.[0].end,
      combined.busy,
      combined.openings,
      partial.openings,
      partial.warnings.length,
      JSON.stringify(partial).includes('sensitive'),
      denied.openings,
    ],
    expected: [
      0,
      [],
      1,
      true,
      1,
      '2030-03-10T03:00:00-04:00',
      [{ start: '2030-03-10T00:00:00-05:00', end: '2030-03-10T03:45:00-04:00' }],
      [{ start: '2030-03-10T03:45:00-04:00', end: '2030-03-11T00:00:00-04:00' }],
      undefined,
      1,
      false,
      undefined,
    ],
  })
})

test('An explicit connection can establish availability independently of another account', async () => {
  const selected = source('jane')
  const list = async () => ({ sources: [selected], warnings: ['Another account is offline.'] })
  const request = { ...range, op: 'calendar.availability' as const }
  const all = await queryCalendars(list, request)
  const only = { ...request, calendars: [selected.info.id] }
  const specific = await queryCalendars(list, only)
  selected.busy = async () => [{ start: flight.end, end: flight.start }]
  const corrupt = await queryCalendars(list, only)
  assert({
    given: 'one connected account, unrelated discovery errors and a subsequent malformed busy interval',
    should: 'suggest openings only when the requested calendars are verified',
    actual: [all.openings, specific.openings?.length, corrupt.openings, corrupt.warnings.length],
    expected: [undefined, 1, undefined, 1],
  })
})

test('Calendar input and grant boundaries fail closed', async () => {
  const item = source('jane')
  const grant: CalendarGrant = { id: 'test', connection: { ...item.info }, access: 'details' }
  item.info.access = 'availability'
  const downgraded = await queryCalendars(discover(item), search, [grant])
  const absent = await queryCalendars(discover(source('sam')), search, [grant])
  const invalid = [
    { ...search, timezone: 'Unknown/Place' },
    { ...search, from: '2030-02-29' },
    { ...search, calendars: [] },
    { op: 'calendar.read', calendar: item.info.id, event: '../private' },
    { ...search, grant: 'details' },
    { op: 'calendar.delete' },
  ]
  assert({
    given: 'a provider downgrade, another path to the same calendar and malformed requests',
    should: 'respect current rights, never substitute accounts and reject invalid inputs and writes',
    actual: [
      downgraded.events,
      downgraded.calendars[0].access,
      absent.events,
      absent.warnings.length,
      invalid.every((i) => !calendarAction.safeParse(i).success),
    ],
    expected: [[], 'availability', [], 1, true],
  })
})
