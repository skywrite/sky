import { assert, test } from '#test'
import type { ThreadSummary } from '../day/day.tsx'
import { sidebarChatRows } from './sidebarRows.ts'

const TODAY = '2026-11-24'

function thread(overrides: Partial<ThreadSummary> = {}): ThreadSummary {
  return {
    id: 'atlas',
    title: 'Atlas API migration plan',
    state: 'done',
    line: null,
    when: '13:42',
    day: TODAY,
    turns: 2,
    busy: false,
    parent: null,
    inherited: 0,
    saved: null,
    ...overrides,
  }
}

test('sidebar chat rows filter day threads and nest live branches under their live parent', () => {
  const rows = sidebarChatRows(
    [
      thread({ id: 'day-2026-11-24', title: 'Day composer' }),
      thread({ id: 'pricing', title: 'Widget-V2 pricing', when: '14:15', state: 'thinking', busy: true }),
      thread({
        id: 'leaf',
        title: 'Latency fallback',
        parent: { id: 'branch', chat: 'actions/ai-chats/Rollback.md', turn: 2, title: 'Rollback checklist' },
      }),
      thread({
        id: 'branch-b',
        title: 'Canary rollout',
        parent: { id: 'atlas', chat: 'actions/ai-chats/Atlas.md', turn: 3, title: 'Atlas API migration plan' },
      }),
      thread({
        id: 'branch',
        title: 'Rollback checklist',
        saved: 'actions/ai-chats/Rollback.md',
        parent: { id: null, chat: 'actions/ai-chats/Atlas.md', turn: 1, title: 'Atlas API migration plan' },
      }),
      thread({ id: 'atlas', title: 'Atlas API migration plan', saved: 'actions/ai-chats/Atlas.md' }),
      thread({
        id: 'orphan',
        title: 'Closed parent branch',
        parent: { id: 'gone', chat: 'actions/ai-chats/Closed.md', turn: 1, title: 'Closed' },
      }),
    ],
    TODAY,
  )

  assert({
    given: 'root threads, branches matched by id or saved path, a grandchild, an orphan branch, and a day thread',
    should:
      'drop day threads, keep newest-first roots, and indent live branches by parent turn under their live parent',
    actual: rows.map((row) => [row.id, row.depth]),
    expected: [
      ['pricing', 0],
      ['atlas', 0],
      ['branch', 1],
      ['leaf', 2],
      ['branch-b', 1],
      ['orphan', 0],
    ],
  })
})

test('sidebar chat rows tolerate cyclic parent references without dropping any live chat', () => {
  const rows = sidebarChatRows([
    thread({
      id: 'first',
      title: 'First',
      parent: { id: 'second', chat: '', turn: 1, title: 'Second' },
    }),
    thread({
      id: 'second',
      title: 'Second',
      parent: { id: 'first', chat: '', turn: 1, title: 'First' },
    }),
  ])

  assert({
    given: 'two live chats pointing at each other as parents',
    should: 'render each chat exactly once',
    actual: rows.map((row) => row.id),
    expected: ['first', 'second'],
  })
})

test('sidebar chat rows lead with the most recently used chat, whatever order the service lists them in', () => {
  const used = (id: string, day: string, when: string, later: ThreadSummary['activity'] = {}) =>
    thread({ id, title: id, day, when, activity: { [day]: { when, turns: 1 }, ...later } })
  const rows = sidebarChatRows(
    [
      // After a restart the service lists chats by when they started, newest first.
      used('started-last', '2026-11-23', '12:30'),
      used('continued', '2026-11-22', '21:00', { '2026-11-23': { when: '16:00', turns: 1 } }),
      used('short', '2026-11-21', '10:10'),
      used('long', '2026-11-21', '10:50'),
    ],
    TODAY,
  )
  assert({
    given: 'a chat continued a day after it started and one that outlasted a chat started after it',
    should: 'order every chat by its last message, date and time',
    actual: rows.map((row) => row.id),
    expected: ['continued', 'started-last', 'long', 'short'],
  })
})

test('sidebar chat rows move a chat up with the branch used last and keep the service’s order within a minute', () => {
  const at = (when: string) => ({ when, activity: { [TODAY]: { when, turns: 1 } } })
  const rows = sidebarChatRows(
    [
      thread({ id: 'just-now', title: 'Widget-V2 pricing', ...at('14:15') }),
      thread({ id: 'same-minute', title: 'Team-Survey', ...at('14:15') }),
      thread({ id: 'atlas', title: 'Atlas API migration plan', saved: 'actions/ai-chats/Atlas.md', ...at('09:00') }),
      thread({
        id: 'branch',
        title: 'Rollback checklist',
        inherited: 2,
        parent: { id: 'atlas', chat: 'actions/ai-chats/Atlas.md', turn: 1, title: 'Atlas API migration plan' },
        ...at('15:30'),
      }),
    ],
    TODAY,
  )
  assert({
    given: 'a morning chat whose branch was used last, and two chats used in the same minute',
    should: 'list the family in use first and leave the tied chats in the service’s order',
    actual: rows.map((row) => [row.id, row.depth]),
    expected: [
      ['atlas', 0],
      ['branch', 1],
      ['just-now', 0],
      ['same-minute', 0],
    ],
  })
})
