import { assert, test } from '#test'
import {
  isNeedsResponseExpired,
  NEEDS_RESPONSE_EXPIRY_HOURS,
  passesNeedsResponseScreen,
  sortNeedsResponseItems,
} from './score.ts'
import type { NeedsResponseItem } from './types.ts'

test('7-day expiry and Jev screen thresholds behave cleanly at boundaries', () => {
  assert({
    given: 'ages just below and at the 7-day cap',
    should: 'expire at 168 hours (7 days)',
    actual: [
      isNeedsResponseExpired(NEEDS_RESPONSE_EXPIRY_HOURS - 0.1),
      isNeedsResponseExpired(NEEDS_RESPONSE_EXPIRY_HOURS),
    ],
    expected: [false, true],
  })

  assert({
    given: 'Jev screen verdicts around the admission cutoffs',
    should: 'require both needsResponse and ownerAddressed thresholds to pass',
    actual: [
      passesNeedsResponseScreen({ needsResponse: 0.7, ownerAddressed: 0.8 }),
      passesNeedsResponseScreen({ needsResponse: 0.3, ownerAddressed: 0.9 }),
      passesNeedsResponseScreen({ needsResponse: 0.8, ownerAddressed: 0.2 }),
    ],
    expected: [true, false, false],
  })
})

test('sortNeedsResponseItems orders by available points, sender score, newest message, then ID', () => {
  const make = (overrides: Partial<NeedsResponseItem> & { id: string }): NeedsResponseItem => ({
    version: 'v1',
    source: 'Slack',
    kind: 'dm',
    sender: 'Jane Doe',
    summary: 'Quick question',
    receivedAt: '2025-03-14T12:00:00Z',
    receivedLocal: '2025-03-14 12:00',
    ageHours: 2,
    points: 80,
    dropsInMinutes: 120,
    personScore: 100,
    priority: overrides.points ?? 80,
    href: 'https://example.slack.com/archives/D1/p1',
    ...overrides,
  })

  const sorted = sortNeedsResponseItems([
    make({ id: 'no-points', points: 0, personScore: 900 }),
    make({ id: 'b' }),
    make({ id: 'unscored', personScore: 0, inMacContacts: true, receivedAt: '2025-03-14T12:30:00Z' }),
    make({ id: 'a' }),
    make({ id: 'newer', receivedAt: '2025-03-14T12:00:00.5Z' }),
    make({ id: 'full-points', points: 100, personScore: 0, kind: 'group' }),
  ])

  assert({
    given:
      'an unscored sender with a 100-point reply, several 80-point replies, and a 0-point reply from a top contact',
    should: 'show the highest reward first and use sender score, receipt time, then ID to break ties',
    actual: sorted.map((item) => item.id),
    expected: ['full-points', 'newer', 'a', 'b', 'unscored', 'no-points'],
  })
})
