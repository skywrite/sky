export interface CalendarAttendee {
  email: string
  name?: string
  self: boolean
  response: 'accepted' | 'declined' | 'tentative' | 'needsAction'
}

export interface CalendarEvent {
  id: string
  calendarId?: string
  etag?: string
  description?: string
  timezone?: string
  endTimezone?: string
  organizer?: { email?: string; self?: boolean }
  recurringEventId?: string
  recurrence?: string[]
  attendeesOmitted?: boolean
  resourceEmails?: string[]
  /** Provider-independent identity; survives the same event syncing into other calendars. */
  iCalUid?: string
  /** Email of the account whose calendar produced the event. */
  account: string
  title: string
  /** RFC 3339 with offset for timed events; YYYY-MM-DD when allDay. */
  start: string
  end: string
  allDay: boolean
  /** Humans only — room/resource entries are dropped at normalization. */
  attendees: CalendarAttendee[]
  /** This account's own RSVP, when it appears in the attendee list. */
  selfResponse?: CalendarAttendee['response']
  /** 'default' | 'focusTime' | 'outOfOffice' | 'workingLocation' | 'birthday' | 'fromGmail' */
  eventType: string
  /** 'confirmed' | 'tentative' | 'cancelled' */
  status: string
  /** Transparent entries appear on the calendar without occupying time. */
  transparency?: string
  conferenceUrl?: string
  location?: string
  htmlLink?: string
}

export const attendsCalendarEvent = (event: CalendarEvent): boolean =>
  event.status !== 'cancelled' && event.selfResponse !== 'declined'

export const blocksCalendarTime = (event: CalendarEvent): boolean =>
  event.transparency !== 'transparent' && event.eventType !== 'workingLocation' && event.eventType !== 'birthday'

/** Shared copies may expose only “Busy” on one calendar and the meeting name on another. */
export function preferCalendarTitle(current: string, candidate: string): string {
  return !current || current.toLowerCase() === 'busy' ? candidate.trim() || current : current
}
