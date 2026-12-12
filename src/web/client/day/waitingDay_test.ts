import { assert, test } from '#test'
import { createWaiting, type WaitingChange } from '../offline/waiting.ts'
import type { DayData, DayItem } from './day.tsx'
import { awayActions, listOf, withWaiting } from './waitingDay.ts'

const DAY = '2030-04-08'

const row = (list: string, text: string, more: Partial<DayItem> = {}): DayItem => ({
  text,
  done: false,
  category: list === 'Reminders' ? null : list.split(' ')[0]!,
  time: null,
  link: null,
  list,
  raw: text,
  revision: `rev-${text}`,
  ...more,
})

function day(lists: { todos?: DayItem[]; reminders?: DayItem[] } = {}, ymd = DAY): DayData {
  const ref = { ymd, label: 'Monday', meta: 'Mon 04-08', dayRelativePath: `time/${ymd}/day.md` }
  return {
    today: ref,
    day: { ...ref, dateLabel: 'Monday, April 8, 2030' },
    days: [ref],
    due: null,
    section: null,
    chats: [],
    summary: null,
    record: {
      started: '08:00',
      summarized: false,
      mostImportant: [],
      commitments: [],
      todos: lists.todos ?? [],
      reminders: lists.reminders ?? [],
      done: [],
      meetings: [],
      events: [],
      videos: [],
      messages: { involved: [], archive: [] },
      notes: [],
      journals: [],
      skipped: 0,
    },
  }
}

const memory = () => {
  let text: string | null = null
  return createWaiting({ read: async () => text, write: async (next) => void (text = next) })
}

const seen = (view: DayData, lists: 'todos' | 'reminders' | 'commitments' | 'done' = 'todos') =>
  view.record[lists].map((item) => `${item.done ? '[x]' : '[ ]'} ${item.text}${item.waiting ? ' (waiting)' : ''}`)

test('waiting changes are shown on their day as made', () => {
  const outline = row('Professional Todos', 'Review the Atlas outline')
  const note = row('Professional Todos', 'Draft the release note', { done: true })
  const water = row('Reminders', 'Drink water')
  const view = day({ todos: [outline, note], reminders: [water] })
  const changes: WaitingChange[] = [
    { id: 'a', ymd: DAY, op: 'tick', done: true, row: { list: outline.list, raw: outline.raw, text: outline.text } },
    { id: 'b', ymd: DAY, op: 'tick', done: false, row: { list: note.list, raw: note.raw, text: note.text } },
    { id: 'c', ymd: DAY, op: 'clear', row: { list: water.list, raw: water.raw, text: water.text } },
    { id: 'd', ymd: DAY, op: 'add', input: { kind: 'todos', text: 'Book the hotel', category: 'Personal' } },
    { id: 'e', ymd: DAY, op: 'add', input: { kind: 'reminders', text: 'Stretch', category: 'Professional' } },
  ]
  const shown = withWaiting(view, changes)

  assert({
    given: 'a tick, an untick, a cleared reminder and two new rows waiting on a day',
    should: 'show each as made and mark what waits, leaving the Mac’s own answer untouched',
    actual: [seen(shown), seen(shown, 'reminders'), seen(view), seen(view, 'reminders')],
    expected: [
      [
        '[x] Review the Atlas outline (waiting)',
        '[ ] Draft the release note (waiting)',
        '[ ] Book the hotel (waiting)',
      ],
      ['[ ] Stretch (waiting)'],
      ['[ ] Review the Atlas outline', '[x] Draft the release note'],
      ['[ ] Drink water'],
    ],
  })

  const added = shown.record.todos[2]!
  assert({
    given: 'a new to-do',
    should: 'sit under the heading the Mac will file it under, as a row of its own that is not on the Mac yet',
    actual: [added.list, added.category, added.added, listOf({ kind: 'commitments', text: 'x', category: 'Personal' })],
    expected: ['Personal Todos', 'Personal', true, 'Personal Commitments'],
  })
})

test('only changes that still stand, for the day shown, are laid over it', () => {
  const outline = row('Professional Todos', 'Review the Atlas outline')
  const view = day({ todos: [outline] })
  const address = { list: outline.list, raw: outline.raw, text: outline.text }

  assert({
    given: 'a change for another day, one the Mac refused, and one whose row is gone',
    should: 'show the day as the Mac gave it, the very same answer',
    actual:
      withWaiting(view, [
        { id: 'a', ymd: '2030-04-07', op: 'tick', done: true, row: address },
        { id: 'b', ymd: DAY, op: 'tick', done: true, row: address, problem: { why: 'changed' } },
      ]) === view &&
      seen(
        withWaiting(view, [{ id: 'c', ymd: DAY, op: 'tick', done: true, row: { ...address, raw: 'Something else' } }]),
      ).join() === '[ ] Review the Atlas outline',
    expected: true,
  })

  const twice = withWaiting(view, [
    { id: 'd', ymd: DAY, op: 'add', input: { kind: 'todos', text: outline.text, category: 'Professional' } },
    {
      id: 'e',
      ymd: DAY,
      op: 'add',
      input: { kind: 'todos', text: outline.text, category: 'Professional' },
      done: true,
    },
  ])
  assert({
    given: 'two new rows with the words of a row already there, the second ticked before it was sent',
    should: 'keep all three apart, and show the tick',
    actual: twice.record.todos.map((item) => [item.occurrence ?? 0, item.done]),
    expected: [
      [0, false],
      [1, false],
      [2, true],
    ],
  })
})

test('out of reach, a tick or a new row becomes a waiting change that can be taken back', async () => {
  const waiting = memory()
  const away = awayActions(waiting, DAY)
  const view = day({
    todos: [row('Professional Todos', 'Review the Atlas outline', { occurrence: 0 })],
    reminders: [row('Reminders', 'Drink water')],
  })
  const shown = () => withWaiting(view, waiting.snapshot())

  const untick = await away.tick(shown().record.todos[0]!)
  assert({
    given: 'a row ticked',
    should: 'keep the tick with the address the Mac will find the row by',
    actual: [
      waiting.snapshot().map((change) => (change.op === 'tick' ? [change.done, change.row] : null)),
      seen(shown()),
    ],
    expected: [
      [
        [
          true,
          {
            list: 'Professional Todos',
            raw: 'Review the Atlas outline',
            occurrence: 0,
            revision: 'rev-Review the Atlas outline',
            text: 'Review the Atlas outline',
          },
        ],
      ],
      ['[x] Review the Atlas outline (waiting)'],
    ],
  })

  await away.tick(shown().record.todos[0]!)
  assert({
    given: 'the same row unticked again',
    should: 'leave nothing to send: the day is as the Mac has it',
    actual: [waiting.snapshot().length, seen(shown())],
    expected: [0, ['[ ] Review the Atlas outline']],
  })
  await untick!()

  const remove = await away.add({ kind: 'todos', text: 'Book the hotel', category: 'Personal' }, 'request-1')
  await away.tick(shown().record.todos[1]!)
  assert({
    given: 'a new row, ticked before it could be sent',
    should: 'stay one change, a new row that is done',
    actual: waiting
      .snapshot()
      .map((change) => (change.op === 'add' ? [change.id, change.input.text, change.done] : null)),
    expected: [['request-1', 'Book the hotel', true]],
  })

  const restore = await away.clear(shown().record.reminders[0]!)
  assert({
    given: 'a reminder ticked',
    should: 'clear it from the day',
    actual: [seen(shown(), 'reminders'), waiting.snapshot().at(-1)?.op],
    expected: [[], 'clear'],
  })

  await restore!()
  await remove!()
  assert({
    given: 'the clear and the new row taken back',
    should: 'bring the reminder back and drop the row',
    actual: [seen(shown(), 'reminders'), seen(shown())],
    expected: [['[ ] Drink water'], ['[ ] Review the Atlas outline']],
  })
})

test('a change that cannot be kept on the device is not shown as made', async () => {
  const waiting = createWaiting({
    read: async () => null,
    write: async () => {
      throw new Error('No room left on this device.')
    },
  })
  const away = awayActions(waiting, DAY)

  assert({
    given: 'a device that cannot write the list',
    should: 'report that the tick and the new row were not kept',
    actual: [
      await away.tick(row('Professional Todos', 'Review the Atlas outline')),
      await away.add({ kind: 'todos', text: 'Book the hotel', category: 'Personal' }, 'request-1'),
      waiting.snapshot(),
    ],
    expected: [null, null, []],
  })
})
