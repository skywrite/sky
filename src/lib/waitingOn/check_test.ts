import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import * as path from 'node:path'
import { assert, test } from '#test'
import { ZonedDateTime } from '#universal/dates/nbdt/mod.ts'
import { type CheckOptions, checkWaiting } from './check.ts'
import type { Evidence, Owed, Talk } from './evidence.ts'
import type { Reading, ReadingInput } from './read.ts'
import { createWaitingStore, type WaitingStore } from './store.ts'
import { added, changed, line, owed, talk } from './testHelpers.ts'

interface Setup {
  store: WaitingStore
  /** What each reading was given */
  asked: ReadingInput[]
  evidence: { talks: Talk[]; mail: Record<string, string>; failed: Evidence['failed'] }
  /** What the model answers next, in order */
  answers: (Reading | Error)[]
  check: (over?: Partial<CheckOptions>) => ReturnType<typeof checkWaiting>
}

async function setup(run: (setup: Setup) => Promise<void>) {
  const root = await mkdtemp(path.join(tmpdir(), 'sky-waiting-check-'))
  const store = createWaitingStore(path.join(root, 'list.json'))
  const asked: ReadingInput[] = []
  const answers: Setup['answers'] = []
  const evidence: Setup['evidence'] = { talks: [], mail: {}, failed: [] }
  try {
    await run({
      store,
      asked,
      answers,
      evidence,
      check: (over) =>
        checkWaiting({
          store,
          gather: async () => evidence,
          read: async (input) => {
            asked.push(input)
            const answer = answers.shift() ?? { add: [], change: [] }
            if (answer instanceof Error) throw answer
            return answer
          },
          owner: 'Sam Owner',
          isOwner: (name) => name === 'Sam Owner',
          rules: 'Keep track.',
          now: () => new ZonedDateTime({ date: '2026-01-08', time: '09:00', timezone: 'UTC' }),
          ...over,
        }),
    })
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}

const ask = line('2026-01-07 09:15', 'Sam Owner', 'Can you get the NDA signed this week?')
const answer = line('2026-01-08 08:30', 'Jane Doe', 'Here it is, signed.')
/** So long that it needs a batch of its own */
const long = (at: string) => line(at, 'Jane Doe', 'x'.repeat(119_990))

test('checkWaiting() reads what is new, once', () =>
  setup(async ({ store, asked, answers, evidence, check }) => {
    evidence.talks = [talk([ask])]
    evidence.mail = { 'Email:a:1': '7' }
    answers.push({ add: [added()], change: [] })
    const first = await check()
    const list = await store.read()
    assert({
      given: 'a first check',
      should: 'put what it finds on the list and remember what it read',
      actual: [first, list.items.map(({ what }) => what), list.mail, list.checked, list.running, list.problem],
      expected: [
        { outcome: 'done', added: 1, closed: 0 },
        ['the signed NDA'],
        { 'Email:a:1': '7' },
        '2026-01-08T09:00:00Z',
        null,
        null,
      ],
    })
    const again = await check()
    evidence.talks = [talk([ask, answer])]
    answers.push({
      add: [],
      change: [changed({ state: 'delivered', said: [{ message: 'm1', kind: 'delivered', quote: 'signed' }] })],
    })
    const third = await check()
    assert({
      given: 'nothing new, then an answer',
      should: 'ask no model the first time, and show it only the answer the second',
      actual: [
        again,
        third,
        asked.length,
        asked[1]!.batch.talks.map(({ earlier, fresh }) => [earlier.length, fresh.map(({ line: { words } }) => words)]),
        (await store.read()).items[0]!.state,
      ],
      expected: [
        { outcome: 'nothing', added: 0, closed: 0 },
        { outcome: 'done', added: 0, closed: 1 },
        2,
        [[1, ['Here it is, signed.']]],
        'delivered',
      ],
    })
  }))

test('checkWaiting() goes on where it stopped', () =>
  setup(async ({ store, asked, answers, evidence, check }) => {
    evidence.talks = [talk([ask, long('2026-01-07 10:00'), long('2026-01-07 11:00')])]
    answers.push({ add: [added()], change: [] })
    const limited = await check({ batches: 1 })
    const after = await store.read()
    assert({
      given: 'one batch at a time',
      should: 'save what it has, and not call itself done',
      actual: [limited.outcome, after.items.length, after.checked, asked[0]!.more],
      expected: ['more', 1, null, true],
    })
    answers.push({ add: [], change: [] }, new Error('The model is offline.'))
    const failed = await check().catch((error: Error) => error.message)
    const stopped = await store.read()
    assert({
      given: 'a model that fails halfway',
      should: 'say why, keep what was read and let the next check run',
      actual: [failed, stopped.problem, stopped.running, stopped.items.length, stopped.checked],
      expected: ['The model is offline.', 'The model is offline.', null, 1, null],
    })
    const before = asked.length
    const last = await check()
    assert({
      given: 'the next check',
      should: 'read only what is left',
      actual: [last.outcome, asked.length - before, (await store.read()).problem],
      expected: ['done', 1, null],
    })
  }))

test('checkWaiting() leaves a running check alone', () =>
  setup(async ({ store, evidence, asked, check }) => {
    evidence.talks = [talk([ask])]
    await store.start('2026-01-08T09:00:00Z', '2025-12-25')
    assert({
      given: 'another check under way',
      should: 'read nothing',
      actual: [await check(), asked.length],
      expected: [{ outcome: 'busy', added: 0, closed: 0 }, 0],
    })
  }))

test('checkWaiting() follows new rules', () =>
  setup(async ({ asked, answers, evidence, check }) => {
    evidence.talks = [talk([ask])]
    answers.push({ add: [added()], change: [] })
    await check()
    await check({ rules: 'Let things go after three days.' })
    const { batch, rules } = asked[1]!
    assert({
      given: 'rules the owner changed, and nothing new to read',
      should: 'go over the list once with the new rules',
      actual: [asked.length, batch.talks, rules],
      expected: [2, [], 'Let things go after three days.'],
    })
    await check({ rules: 'Let things go after three days.' })
    assert({ given: 'the same rules again', should: 'leave it at that', actual: asked.length, expected: 2 })
  }))

test('checkWaiting() keeps its place in a mail account it cannot reach', () =>
  setup(async ({ store, evidence, check }) => {
    evidence.mail = { 'Email:a:1': '7' }
    await check()
    evidence.mail = {}
    evidence.failed = [{ source: 'Gmail', says: 'Sky couldn’t read Gmail.' }]
    await check()
    const { mail, failed } = await store.read()
    assert({
      given: 'mail out of reach',
      should: 'say so, and not read every thread again later',
      actual: [mail, failed.map(({ source }) => source)],
      expected: [{ 'Email:a:1': '7' }, ['Gmail']],
    })
  }))

test('checkWaiting() reads by the clock on the wall', () =>
  setup(async ({ asked, evidence, check }) => {
    evidence.talks = [talk([ask])]
    let today = ''
    await check({
      now: () => new ZonedDateTime({ date: '2026-01-07', time: '25:10', timezone: 'UTC' }),
      gather: async (since) => {
        today = since.today.ymd
        return evidence
      },
    })
    assert({
      given: 'a day still open after midnight',
      should: 'use the new day, as messages do',
      actual: [today, asked[0]!.now],
      expected: ['2026-01-08', '2026-01-08 01:10'],
    })
  }))

test('checkWaiting() says who to look for', () =>
  setup(async ({ store, evidence, check }) => {
    const target = {
      medium: 'Email' as const,
      account: 'sam@example.com',
      thread: 't1',
      link: 'https://mail.google.com/mail/#all/t1',
      to: 'jane@example.com',
    }
    const items = [
      owed({ id: 'mail', place: { via: 'Gmail', oneToOne: true, target } }),
      owed({ id: 'chat', who: 'John Smith' }),
      owed({ id: 'done', who: 'Alex Roe', state: 'delivered' }),
    ]
    await store.change((list) => ({ ...list, items }))
    let looked: Owed | undefined
    await check({
      gather: async (since) => {
        looked = since.owed
        return evidence
      },
    })
    assert({
      given: 'two things still open and one that arrived',
      should: 'name the people and the conversations of the first two',
      actual: [looked!.people, [...looked!.talks]],
      expected: [['Jane Doe', 'jane@example.com', 'John Smith'], ['Slack:dm:D111']],
    })
  }))

test('checkWaiting() counts what it checked off', () =>
  setup(async ({ store, evidence, answers, check }) => {
    evidence.talks = [talk([answer])]
    await store.change((list) => ({ ...list, items: [owed({ state: 'delivered' })] }))
    answers.push({
      add: [],
      change: [changed({ state: 'open', said: [{ message: 'm1', kind: 'news', quote: 'Here it is' }] })],
    })
    assert({
      given: 'something closed that turns out to be open',
      should: 'not count it as checked off',
      actual: [await check(), (await store.read()).items[0]!.state],
      expected: [{ outcome: 'done', added: 0, closed: 0 }, 'open'],
    })
  }))
