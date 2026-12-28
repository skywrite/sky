import { calendarDayStart, calendarInstant, calendarTimestamp, Instant, PlainDate } from '#universal/dates/nbdt/mod.ts'
import { attendsCalendarEvent, blocksCalendarTime, preferCalendarTitle, type CalendarEvent } from './event.ts'
import type {
  CalendarAction,
  CalendarConnection,
  CalendarDirectory,
  CalendarGrant,
  CalendarResult,
  EventSummary,
  Interval,
} from './protocol.ts'
import type { CalendarSource, DiscoverCalendars } from './source.ts'

export class CalendarError extends Error {}

export async function calendarDirectory(discover: DiscoverCalendars): Promise<CalendarDirectory> {
  const { sources, warnings } = await discover()
  return { calendars: sources.map((s) => s.info), warnings }
}

const unavailable = 'Calendar access is unavailable. Refresh calendar_list and check Calendars in Resources.'
const detailsRequired =
  'This calendar only shares availability. Request event details in Resources to search or open events.'
const wire = (ms: number) => Instant.fromEpochMilliseconds(ms).toString()

/** Only expose the intersection of today's provider access and this registration's grants.
 * An empty grant list must never fall through to the owner's enumeration. */
async function select(discover: DiscoverCalendars, input: CalendarAction, grants?: CalendarGrant[]) {
  const wanted =
    input.op === 'calendar.list' ? undefined : input.op === 'calendar.read' ? [input.calendar] : input.calendars
  const allowed = grants?.filter((g) => !wanted || wanted.includes(g.connection.id))
  if (allowed && wanted?.some((id) => !allowed.some((g) => g.connection.id === id)))
    throw new CalendarError(unavailable)
  if (allowed && !allowed.length)
    return { sources: [], warnings: ['No calendars are shared. The owner can grant access in Settings → Resources.'] }
  const directory = await discover()
  const sources: CalendarSource[] = []
  // A failed unrelated account cannot invalidate a successful lookup of an exact connection.
  const warnings = grants || wanted ? [] : [...directory.warnings]
  for (const source of directory.sources) {
    const { info } = source
    if (wanted && !wanted.includes(info.id)) continue
    const grant = allowed?.find((g) => g.connection.id === info.id)
    if (allowed && !grant) continue
    const access = grant && grant.access !== 'details' ? 'availability' : info.access
    sources.push({ ...source, info: { ...info, access } })
  }
  for (const grant of allowed ?? []) {
    if (!sources.some((s) => s.info.id === grant.connection.id))
      warnings.push('Could not check ' + grant.connection.name + '. Check the connection in Resources.')
  }
  if (wanted?.some((id) => !sources.some((s) => s.info.id === id))) throw new CalendarError(unavailable)
  if (!sources.length && !warnings.length)
    warnings.push('No calendars found. Connect Google in Settings → Connections.')
  return { sources, warnings }
}

function summary(event: CalendarEvent, info: CalendarConnection, zone?: string): EventSummary {
  const startZone = event.timezone ?? info.timezone
  const endZone = event.endTimezone ?? startZone
  return {
    calendar: info.id,
    event: event.id,
    title: event.title.slice(0, 500),
    allDay: event.allDay,
    ...(event.allDay
      ? { start: event.start, end: event.end }
      : {
          start: calendarTimestamp(event.start, zone ?? startZone),
          end: calendarTimestamp(event.end, zone ?? endZone),
          startZone,
          endZone,
        }),
    busy: attendsCalendarEvent(event) && blocksCalendarTime(event),
    status: event.status,
    response: event.selfResponse,
    type: event.eventType,
    location: event.location?.slice(0, 500),
    url: event.htmlLink?.slice(0, 2048),
  }
}

async function read(source: CalendarSource, id: string): Promise<CalendarResult['event']> {
  if (source.info.access !== 'details') throw new CalendarError(detailsRequired)
  try {
    const event = await source.read(id)
    if (event.id !== id || event.status === 'cancelled') throw new Error('Changed event.')
    return {
      ...summary(event, source.info),
      description: event.description?.slice(0, 24000),
      organizer: event.organizer?.email,
      attendees: event.attendees.slice(0, 100).map(({ name, email, response }) => ({ name, email, response })),
      partial: Boolean(
        event.attendeesOmitted || event.attendees.length > 100 || (event.description?.length ?? 0) > 24000,
      ),
      conferenceUrl: event.conferenceUrl,
      recurring: Boolean(event.recurringEventId || event.recurrence?.length),
    }
  } catch {
    throw new CalendarError(
      'Could not open the event on ' + source.info.name + '. Search again to check whether it moved or was canceled.',
    )
  }
}

type Range = Extract<CalendarAction, { from: string }>
function windowOf(input: Range) {
  if (input.from > input.through) throw new CalendarError('Choose an end date on or after the start date.')
  const first = new PlainDate(input.from)
  // Bound each provider read, including infinite recurring series. The next page can continue into any year.
  const limit = first.addDays(30).ymd
  const through = limit < input.through ? limit : input.through
  const after = new PlainDate(through).addDays(1)
  const start = calendarDayStart(first.ymd, input.timezone)
  const end = calendarDayStart(after.ymd, input.timezone)
  const next = through < input.through ? { from: after.ymd } : undefined
  return { start, end, through, next }
}

async function search(
  sources: CalendarSource[],
  input: Extract<Range, { op: 'calendar.search' }>,
  { start, end }: ReturnType<typeof windowOf>,
  result: CalendarResult,
) {
  // A floating all-day date can already have ended in the source's time zone.
  const bounds = { timeMin: wire(start - 2 * 86400000), timeMax: wire(end + 2 * 86400000) }
  const groups = await Promise.all(
    sources.map(async (source) => {
      if (source.info.access !== 'details') {
        result.warnings.push(source.info.name + ' shares availability only. Event details were excluded.')
        return []
      }
      try {
        const events = await source.search(bounds, input.query)
        return events.flatMap((event) => {
          if (event.status === 'cancelled') return []
          const time = (value: string) =>
            event.allDay ? calendarDayStart(value, input.timezone) : calendarInstant(value)
          const at = time(event.start)
          const until = time(event.end)
          if (at >= end || until <= start) return []
          const row = summary(event, source.info, input.timezone)
          // Do not merge separate reservations by their titles or erase a changed flight time.
          const key = JSON.stringify([event.iCalUid ?? [source.info.calendarId, event.id], at, until, event.allDay])
          return [{ row, key, at }]
        })
      } catch {
        result.warnings.push('Could not search ' + source.info.name + '. Retry or check the connection.')
        return []
      }
    }),
  )
  const unique = new Map<string, EventSummary>()
  for (const { row, key } of groups.flat().sort((a, b) => a.at - b.at || a.key.localeCompare(b.key))) {
    const previous = unique.get(key)
    if (previous) {
      if (previous.calendar !== row.calendar) {
        const useNew = preferCalendarTitle(previous.title, row.title) !== previous.title
        const chosen = useNew ? row : previous
        chosen.alsoOn = [...new Set([...(previous.alsoOn ?? []), useNew ? previous.calendar : row.calendar])]
        chosen.busy = previous.busy || row.busy
        unique.set(key, chosen)
      }
      continue
    }
    unique.set(key, row)
  }
  const titles = new Map<string, EventSummary>()
  for (const row of unique.values()) {
    if (!row.title || (row.type !== 'fromGmail' && !/\bflight\b/i.test(row.title))) continue
    const label = row.start.slice(0, 10) + '/' + row.title.trim().toLowerCase()
    const other = titles.get(label)
    if (other) {
      other.possibleDuplicate = true
      row.possibleDuplicate = true
    }
    titles.set(label, row)
  }
  const offset = input.offset ?? 0
  result.events = [...unique.values()].slice(offset, offset + 40)
  if (offset + 40 < unique.size) result.next = { from: input.from, offset: offset + 40 }
}

async function availability(
  sources: CalendarSource[],
  input: Extract<Range, { op: 'calendar.availability' }>,
  { start, end }: ReturnType<typeof windowOf>,
  result: CalendarResult,
) {
  const spans = await Promise.all(
    sources.map(async (source) => {
      try {
        const rows = await source.busy({ timeMin: wire(start), timeMax: wire(end) })
        return rows.map((row) => {
          const from = calendarInstant(row.start)
          const until = calendarInstant(row.end)
          if (until <= from) throw new Error('Invalid busy interval.')
          return { start: Math.max(start, from), end: Math.min(end, until) }
        })
      } catch {
        result.warnings.push(
          'Could not verify availability on ' + source.info.name + '. Retry before suggesting times.',
        )
        return []
      }
    }),
  )
  const merged: { start: number; end: number }[] = []
  for (const span of spans.flat().sort((a, b) => a.start - b.start)) {
    if (span.end <= span.start) continue
    const last = merged.at(-1)
    if (last && span.start <= last.end) last.end = Math.max(last.end, span.end)
    else merged.push(span)
  }
  const interval = (a: number, b: number): Interval => ({
    start: calendarTimestamp(a, input.timezone),
    end: calendarTimestamp(b, input.timezone),
  })
  if (merged.length > 250)
    result.warnings.push('More than 250 busy intervals. Choose a shorter range to verify openings.')
  result.busy = merged.slice(0, 250).map((span) => interval(span.start, span.end))
  if (result.warnings.length) return
  result.openings = []
  let cursor = start
  for (const span of [...merged, { start: end, end }]) {
    if (span.start - cursor >= (input.minimumMinutes ?? 1) * 60_000) result.openings.push(interval(cursor, span.start))
    cursor = span.end
  }
}

export async function queryCalendars(
  discover: DiscoverCalendars,
  input: CalendarAction,
  grants?: CalendarGrant[],
): Promise<CalendarResult> {
  const { sources, warnings } = await select(discover, input, grants)
  const result: CalendarResult = { calendars: sources.map((s) => s.info), warnings }
  if (input.op === 'calendar.list') return result
  if (input.op === 'calendar.read') {
    const source = sources[0]
    if (!source) throw new CalendarError(unavailable)
    result.event = await read(source, input.event)
    return result
  }
  const page = windowOf(input)
  Object.assign(result, { from: input.from, through: page.through, timezone: input.timezone, next: page.next })
  if (input.op === 'calendar.search') await search(sources, input, page, result)
  else await availability(sources, input, page, result)
  if (!sources.some((s) => input.op === 'calendar.availability' || s.info.access === 'details')) delete result.next
  return result
}
