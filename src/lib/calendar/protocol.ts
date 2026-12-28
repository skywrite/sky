import { z } from 'zod'

export type CalendarAccess = 'availability' | 'details'

/** One path to a calendar. Multiple accounts can reach the same calendarId. */
export type CalendarConnection = {
  id: string
  calendarId: string
  provider: string
  account: string
  name: string
  timezone: string
  primary: boolean
  role: string
  color?: string
  access: CalendarAccess
}
export type CalendarDirectory = { calendars: CalendarConnection[]; warnings: string[] }
export type CalendarGrant = { id: string; connection: CalendarConnection; access: CalendarAccess }
export type CalendarReport = CalendarDirectory & { grants: CalendarGrant[]; registration: string }

const reference = z.string().regex(/^[a-f0-9]{32}$/)
export const calendarEdit = z.strictObject({
  registration: z.string().min(1).max(128),
  connection: reference,
  previous: z.uuid().nullable(),
  access: z.enum(['off', 'availability', 'details']),
})
export type CalendarEdit = z.infer<typeof calendarEdit>
const timezone = z
  .string()
  .min(1)
  .max(100)
  .refine((zone) => {
    try {
      new Intl.DateTimeFormat('en', { timeZone: zone })
      return true
    } catch {
      return false
    }
  }, 'Choose a valid IANA time zone.')
const range = {
  from: z.iso.date().describe('First civil date, inclusive.'),
  through: z.iso.date().describe('Last civil date, inclusive.'),
  timezone: timezone.describe('IANA zone for the date range and display.'),
  calendars: z
    .array(reference)
    .min(1)
    .max(50)
    .optional()
    .describe('Connection IDs from calendar_list. Omit for all permitted calendars.'),
}
export const searchInput = z.strictObject({
  ...range,
  query: z
    .string()
    .trim()
    .min(1)
    .max(300)
    .optional()
    .describe('Optional text in title, description, location, organizer or guests.'),
  offset: z.number().int().min(0).optional(),
})
export const availabilityInput = z.strictObject({
  ...range,
  minimumMinutes: z.number().int().min(1).max(1440).optional(),
})
export const eventInput = z.strictObject({
  calendar: reference.describe('Exact connection from a calendar_search result.'),
  event: z
    .string()
    .regex(/^[a-zA-Z0-9_-]{1,1024}$/)
    .describe('Exact event or occurrence ID from calendar_search.'),
})
export const calendarAction = z.discriminatedUnion('op', [
  z.strictObject({ op: z.literal('calendar.list') }),
  searchInput.extend({ op: z.literal('calendar.search') }),
  availabilityInput.extend({ op: z.literal('calendar.availability') }),
  eventInput.extend({ op: z.literal('calendar.read') }),
])
export type CalendarAction = z.infer<typeof calendarAction>
export type Interval = { start: string; end: string }
export type EventSummary = Interval & {
  calendar: string
  event: string
  title: string
  allDay: boolean
  busy: boolean
  status: string
  response?: string
  type: string
  startZone?: string
  endZone?: string
  location?: string
  url?: string
  alsoOn?: string[]
  possibleDuplicate?: boolean
}
export type CalendarResult = CalendarDirectory & {
  timezone?: string
  from?: string
  through?: string
  events?: EventSummary[]
  event?: EventSummary & {
    description?: string
    organizer?: string
    attendees: { email: string; name?: string; response: string }[]
    partial: boolean
    conferenceUrl?: string
    recurring?: boolean
  }
  busy?: Interval[]
  openings?: Interval[]
  next?: { from: string; offset?: number }
}
