import { createHash } from 'node:crypto'
import type { CalendarEvent } from './event.ts'
import type { CalendarConnection, Interval } from './protocol.ts'

export type Bounds = { timeMin: string; timeMax: string }
export type CalendarSource = {
  info: CalendarConnection
  search: (bounds: Bounds, query?: string) => Promise<CalendarEvent[]>
  read: (id: string) => Promise<CalendarEvent>
  busy: (bounds: Bounds) => Promise<Interval[]>
}
export type DiscoverCalendars = () => Promise<{ sources: CalendarSource[]; warnings: string[] }>

// Permissions follow a particular provider identity, even when addresses or display names change.
// The shared identifier groups the same underlying calendar across connections.
export function calendarKeys(provider: string, subject: string, calendar: string) {
  const key = (...parts: string[]) => createHash('sha256').update(JSON.stringify(parts)).digest('hex').slice(0, 32)
  return { id: key(provider, subject, calendar), calendarId: key(provider, calendar) }
}
