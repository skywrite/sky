import { assert, test } from '#test'
import type { ThreadSummary } from '../day/day.tsx'
import { lastActive, newestFirst, type Recency, wallClock } from './lastActive.ts'

const DAY = '2026-01-27'

function chat(
  overrides: Partial<Pick<ThreadSummary, 'day' | 'when' | 'activity' | 'inherited'>> = {},
): Pick<ThreadSummary, 'day' | 'when' | 'activity' | 'inherited'> {
  return { day: DAY, when: '09:00', inherited: 0, ...overrides }
}

test('wallClock writes a notebook time so that text order is time order', () => {
  assert({
    given: 'an hour past midnight written on the day it belongs to',
    should: 'name the calendar day and time it happened',
    actual: wallClock(DAY, '25:30'),
    expected: '2026-01-28 01:30',
  })
  assert({
    given: 'a day with no time',
    should: 'sort after the day before and ahead of the day’s own times',
    actual: ['2026-01-27 00:00', wallClock(DAY, ''), '2026-01-26 23:59'].sort(),
    expected: ['2026-01-26 23:59', DAY, '2026-01-27 00:00'],
  })
})

test('lastActive is a chat’s newest message of its own, on any day', () => {
  assert({
    given: 'a chat started one day and used again the next',
    should: 'take the later day’s time',
    actual: lastActive(
      chat({
        day: '2026-01-25',
        when: '16:00',
        activity: { '2026-01-25': { when: '21:00', turns: 1 }, '2026-01-26': { when: '16:00', turns: 1 } },
      }),
    ),
    expected: '2026-01-26 16:00',
  })
  assert({
    given: 'two chats used an hour apart on a day left open until its hours passed 99',
    should: 'order them as they happened',
    actual:
      lastActive(chat({ activity: { [DAY]: { when: '99:00', turns: 1 } } })) <
      lastActive(chat({ activity: { [DAY]: { when: '100:05', turns: 1 } } })),
    expected: true,
  })
  assert({
    given: 'a new branch holding only its parent’s messages',
    should: 'count from the day it was made, never the parent’s last time',
    actual: lastActive(chat({ when: '23:50', inherited: 4, activity: {} })),
    expected: DAY,
  })
  assert({
    given: 'a chat listed without per-day times',
    should: 'fall back to its start day and last time',
    actual: lastActive(chat()),
    expected: '2026-01-27 09:00',
  })
})

test('newestFirst places a chat by the most recently used chat in its family', () => {
  const own: Record<string, Recency> = {
    solo: { active: '2026-01-27 12:00', rank: 0 },
    parent: { active: '2026-01-25 09:00', rank: 3 },
    branch: { active: '2026-01-27 15:00', rank: 1 },
    twin: { active: '2026-01-27 12:00', rank: 2 },
  }
  const branches: Record<string, string[]> = { parent: ['branch'], branch: ['parent'] }
  const newest = newestFirst<string>(
    (id) => own[id],
    (id) => branches[id] ?? [],
  )
  assert({
    given: 'an old chat whose branch was used last, and two chats used in the same minute',
    should: 'lead with the family in use and settle the tie by the service’s order',
    actual: ['twin', 'parent', 'solo'].sort(newest),
    expected: ['parent', 'solo', 'twin'],
  })
  assert({
    given: 'two chats naming each other as parent',
    should: 'still compare them, as equals',
    actual: newest('parent', 'branch'),
    expected: 0,
  })
})
