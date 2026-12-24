import type { NeedsResponseItem, NeedsResponseRequests } from '#lib/needsResponse/mod.ts'
import { ZonedDateTime } from '#universal/dates/nbdt/mod.ts'
import type { Reading } from './readings.ts'

/** A Tuesday morning for tests */
export const NOW = new ZonedDateTime('2026-01-13 09:41', 'America/Chicago')
export const TOMORROW = new ZonedDateTime('2026-01-14 09:41', 'America/Chicago')

export const waiting = (
  id: string,
  sender: string,
  summary: string,
  more: Partial<NeedsResponseItem> = {},
): NeedsResponseRequests['requests'][number] => ({
  item: {
    id,
    version: 'v1',
    source: 'Slack',
    kind: 'dm',
    sender,
    summary,
    receivedAt: '2026-01-13T14:00:00Z',
    receivedLocal: '2026-01-13 08:00',
    ageHours: 2,
    points: 100,
    dropsInMinutes: 120,
    personScore: 1,
    priority: 1,
    href: null,
    ...more,
  },
  conversation: id,
  context: {
    prior: '',
    messages: [{ from: sender, time: '2026-01-13 08:00', body: summary }],
    messageId: id,
    latestId: id,
  },
  target: null,
})

export const reading = (line: string, more: Partial<Reading> = {}): Reading => ({
  kind: 'response',
  line,
  people: [],
  due: null,
  answers: [],
  ...more,
})
