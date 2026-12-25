import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import * as path from 'node:path'
import type { AgentsHost } from '#lib/agents/host.ts'
import type { NeedsResponseRequests } from '#lib/needsResponse/mod.ts'
import { createWaitingStore, type WaitingStore } from '#lib/waitingOn/store.ts'
import { owed, step } from '#lib/waitingOn/testHelpers.ts'
import type { WaitingItem } from '#lib/waitingOn/types.ts'
import { assert, test } from '#test'
import { Instant, instantNow, ZonedDateTime } from '#universal/dates/nbdt/mod.ts'
import { waiting } from '../needsYou/testHelpers.ts'
import { createWaitingHost, type WaitingHost, type WaitingOptions } from './host.ts'

/** A Tuesday morning. The NDA was due the Friday before. */
const NOW = new ZonedDateTime('2026-01-13 09:41', 'UTC')

async function page(
  items: WaitingItem[],
  over: Partial<WaitingOptions>,
  run: (host: WaitingHost, store: WaitingStore, checks: { count: number }) => Promise<void>,
) {
  const root = await mkdtemp(path.join(tmpdir(), 'sky-waiting-host-'))
  const store = createWaitingStore(path.join(root, 'list.json'))
  const now = instantNow()
  await store.change((list) => ({ ...list, items, checked: now, tried: now }))
  const checks = { count: 0 }
  try {
    const host = createWaitingHost({
      store,
      check: async () => {
        checks.count++
        // Long enough for the page to see that it is under way.
        await new Promise((resolve) => setTimeout(resolve, 20))
        return { outcome: 'nothing', added: 0, closed: 0 }
      },
      now: () => NOW,
      links: async () => (name) => (name === 'Jane Doe' ? '/people/jane-doe' : null),
      ...over,
    })
    await run(host, store, checks)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}

const quiet = { due: null, check: '2026-01-12' }
const nudge = step('nudged', '2026-01-13 08:00', null, 'Any news?')
const sent = (at: string) => ({
  state: 'delivered' as const,
  line: '{who} sent the signed NDA.',
  steps: [...owed().steps, step('delivered', at, 'Jane Doe', 'Here it is.')],
})

test('createWaitingHost() sorts what is owed', () =>
  page(
    [
      owed({ id: 'late' }),
      owed({ id: 'later', due: '2026-01-12' }),
      owed({ id: 'heavy', due: '2026-01-05', weight: 'high' }),
      owed({ id: 'nudged', weight: 'high', steps: [...owed().steps, nudge] }),
      owed({ id: 'quiet', ...quiet }),
      owed({ id: 'soon', due: '2026-01-14' }),
      owed({ id: 'today', due: '2026-01-13 16:00' }),
      owed({ id: 'open', due: null, check: '2026-01-19' }),
      owed({ id: 'put off', hold: '2026-01-19' }),
      owed({ id: 'here', ...sent('2026-01-12 17:00') }),
      owed({ id: 'gone', ...sent('2026-01-10 17:00') }),
      owed({ id: 'long gone', ...sent('2026-01-02 17:00') }),
    ],
    {},
    async (host) => {
      const { rows, closed, today, stuck, looking } = await host.report()
      assert({
        given: 'things in every state',
        should: 'put what slipped first, the weightiest of it on top and what was asked about again at its end',
        actual: rows.map(({ id, group, when }) => [id, group, when.text, when.tone]),
        expected: [
          ['heavy', 'off', '8 days late', 'late'],
          ['later', 'off', 'a day late', 'late'],
          ['late', 'off', '4 days late', 'late'],
          ['nudged', 'off', '4 days late', undefined],
          ['quiet', 'quiet', 'since Wed', undefined],
          ['here', 'delivered', 'yesterday', undefined],
          ['put off', 'track', 'back Mon', undefined],
          ['today', 'track', 'by 16:00', undefined],
          ['soon', 'track', 'by tomorrow', undefined],
          ['open', 'track', 'since Wed', undefined],
        ],
      })
      assert({
        given: 'what came off the list',
        should: 'keep the last week of it at the foot',
        actual: [closed.map(({ id, why }) => [id, why]), today, stuck, looking],
        expected: [[['gone', 'Sat']], '2026-01-13', null, false],
      })
    },
  ))

test('createWaitingHost() says how each thing stands', () =>
  page(
    [
      owed({ id: 'late' }),
      owed({ id: 'nudged', steps: [...owed().steps, nudge] }),
      owed({ id: 'open', due: null, check: '2026-01-19' }),
      owed({
        id: 'back',
        due: '2026-01-14 12:00',
        ...sent('2026-01-12 17:00'),
        state: 'open',
        steps: [...sent('2026-01-12 17:00').steps, step('back', '2026-01-13 09:00', null)],
      }),
    ],
    {},
    async (host) => {
      const { rows } = await host.report()
      const says = Object.fromEntries(rows.map((row) => [row.id, [row.line.text, row.note]]))
      assert({
        given: 'late, asked again, without a day, and put back after it was sent',
        should: 'say so in one sentence, and when it comes up again',
        actual: says,
        expected: {
          late: ['Jane Doe hasn’t sent the signed NDA.', 'Was due Friday.'],
          nudged: ['You nudged Jane Doe about the signed NDA.', 'Was due Friday. Sky brings it up again tomorrow.'],
          open: ['Jane Doe is sending you the signed NDA.', 'No date was agreed. Sky brings it up Monday.'],
          back: ['Jane Doe hasn’t sent the signed NDA.', 'Due tomorrow at noon.'],
        },
      })
      const [first] = rows
      assert({
        given: 'something late',
        should: 'say who said what, link the name, and know where a note goes',
        actual: [
          first!.facts.map(({ says: who, words, when }) => [who, words, when]),
          first!.line.names,
          first!.to,
          first!.via,
        ],
        expected: [
          [
            ['You asked', 'Can you get the NDA signed this week?', 'Wed'],
            ['Jane said', 'Yes, you will have it by Friday.', 'Wed'],
          ],
          [{ name: 'Jane Doe', href: '/people/jane-doe' }],
          'Slack',
          'Slack',
        ],
      })
    },
  ))

const question = {
  ...step('stuck', '2026-01-12 10:00', 'Jane Doe', 'Which address?'),
  link: 'https://example.slack.com/archives/D111/p2',
}

test('createWaitingHost() counts a question for the owner once', () =>
  page(
    [
      owed({
        id: 'here',
        state: 'stuck',
        line: '{who} needs the address first.',
        steps: [...owed().steps, { ...question, talk: 'Slack:thread:other' }],
      }),
      owed({ id: 'on needs you', who: 'John Smith', state: 'stuck', steps: [...owed().steps, question] }),
      owed({
        id: 'put off',
        state: 'stuck',
        hold: '2026-01-14',
        steps: [...owed().steps, { ...question, talk: 'Slack:thread:other' }],
      }),
    ],
    {
      requests: async () =>
        ({
          requests: [{ ...waiting('q', 'John Smith', 'Which address?'), conversation: 'Slack:dm:D111' }],
        }) as unknown as NeedsResponseRequests,
    },
    async (host) => {
      const { rows, stuck } = await host.report()
      assert({
        given: 'one question that is on Needs You, one that is not, and one the owner put off',
        should: 'point at the first, answer the second here, and let the third rest',
        actual: [stuck?.text, rows.map(({ id, group, line, answer }) => [id, group, line.text, answer])],
        expected: [
          'John Smith is waiting on you.',
          [
            ['here', 'off', 'Jane Doe needs the address first.', { via: 'Slack', link: question.link }],
            ['put off', 'track', 'Jane Doe is sending you the signed NDA.', undefined],
          ],
        ],
      })
    },
  ))

test('createWaitingHost() settles things', () =>
  page([owed()], {}, async (host, store) => {
    const [row] = (await host.report()).rows
    const { id, version } = row!
    const state = async () => {
      const { state: is, hold, steps } = (await store.read()).items[0]!
      return [is, hold, steps.at(-1)!.kind]
    }
    const after: unknown[] = []
    const { closed } = await host.settle(id, version, 'have')
    after.push(await state())
    await host.bringBack(id)
    after.push(await state())
    const again = async () => (await host.report()).rows[0]!.version
    await host.settle(id, await again(), 'week')
    after.push(await state())
    await host.settle(id, await again(), 'tomorrow')
    after.push(await state())
    const dropped = await host.settle(id, await again(), 'drop')
    after.push(await state())
    assert({
      given: 'I have it, bring it back, next week, tomorrow and let it go',
      should: 'keep each, with the step that says so',
      actual: after,
      expected: [
        ['delivered', null, 'delivered'],
        ['open', null, 'back'],
        ['open', '2026-01-19', 'back'],
        ['open', '2026-01-14', 'back'],
        ['dropped', '2026-01-14', 'dropped'],
      ],
    })
    assert({
      given: 'what the owner took off',
      should: 'say what it was, not that it is missing',
      actual: [closed[0]!.line.text, closed[0]!.why, dropped.closed[0]!.line.text],
      expected: ['You have the signed NDA from Jane Doe.', 'today', 'You no longer need the signed NDA from Jane Doe.'],
    })
    assert({
      given: 'a version from before all that',
      should: 'refuse to change it',
      actual: await host.settle(id, version, 'have').catch((error: Error) => error.message),
      expected: 'This changed while you were looking at it. Review the latest version.',
    })
  }))

test('createWaitingHost() checks when the page is opened', async () => {
  const installs: string[] = []
  const automation = {
    read: async () => ({ name: 'waiting-on', rules: '', active: false }),
    install: async () => void installs.push('installed'),
  }
  await page([owed()], { automation }, async (host, store, checks) => {
    await host.report()
    await host.report({ look: true })
    await host.settled()
    const recent = checks.count
    const before = Instant.fromEpochMilliseconds(Instant.from(instantNow()).epochMilliseconds - 11 * 60_000).toString()
    await store.change((list) => ({ ...list, tried: before, checked: before }))
    await host.report()
    const counted = checks.count
    const { looking, automation: kept } = await host.report({ look: true })
    await host.settled()
    assert({
      given: 'a list checked just now, then one checked eleven minutes ago',
      should: 'read again only for the second, and only for the page itself',
      actual: [recent, counted, checks.count, looking, installs.length],
      expected: [0, 0, 1, true, 2],
    })
    assert({
      given: 'an automation the owner paused',
      should: 'say so, with the way there',
      actual: kept,
      expected: { name: 'waiting-on', active: false, href: '/automations/waiting-on' },
    })
    await store.change((list) => ({ ...list, tried: instantNow(), checked: before }))
    await host.report({ look: true })
    await host.settled()
    assert({ given: 'a check cut off by a restart', should: 'go on right away', actual: checks.count, expected: 2 })
    await store.change((list) => ({ ...list, tried: instantNow(), checked: before, problem: 'offline' }))
    const { stopped } = await host.report({ look: true })
    await host.settled()
    assert({
      given: 'a check that failed a moment ago',
      should: 'wait before it tries again, and say it stopped',
      actual: [checks.count, stopped],
      expected: [2, true],
    })
  })
})

test('createWaitingHost() works before a first day is started', () =>
  page(
    [owed()],
    {
      now: () => {
        throw new Error('No day yet.')
      },
    },
    async (host) => {
      const { rows } = await host.report()
      assert({
        given: 'a notebook without a day',
        should: 'use the computer’s clock',
        actual: rows.map(({ group }) => group),
        expected: ['off'],
      })
    },
  ))

test('createWaitingHost() lists what agents have in hand', () => {
  const items = [
    { id: 'page', revision: 'r1', title: 'Speaker page', status: 'working', due: '2026-01-14' },
    { id: 'kit', revision: 'r2', title: 'Press kit', status: 'queued', due: '2026-01-12' },
    { id: 'plan', revision: 'r3', title: 'Plan', status: 'review' },
  ]
  const agent = { key: 'atlas', name: 'Atlas' }
  const agents = { list: async () => ({ agents: [agent] }) } as unknown as AgentsHost
  const askAgent = async () => ({ assignments: { items } }) as never
  return page([owed()], { agents, askAgent }, async (host) => {
    const { rows } = await host.report()
    assert({
      given: 'work under way, late work, and a draft that waits for the owner',
      should: 'list the first two, each leading to its own page',
      actual: rows.map(({ id, group, line, when, href }) => [id.slice(0, 15), group, line.text, when.text, href]),
      expected: [
        ['2026-01-07_0915', 'off', 'Jane Doe hasn’t sent the signed NDA.', '4 days late', undefined],
        [
          'assignment:atla',
          'off',
          'Atlas will start on “Press kit” next.',
          'was due yesterday',
          '/agents/atlas/work/kit',
        ],
        ['assignment:atla', 'track', 'Atlas is working on “Speaker page”.', 'by tomorrow', '/agents/atlas/work/page'],
      ],
    })
  })
})
