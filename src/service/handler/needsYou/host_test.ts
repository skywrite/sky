import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import * as path from 'node:path'
import type { AgentsHost } from '#lib/agents/host.ts'
import type { NeedsResponseRequests } from '#lib/needsResponse/mod.ts'
import type { OutboxRecord } from '#lib/outbox/types.ts'
import type { WorkstreamRecord } from '#lib/workstreams/types.ts'
import { dayFile } from '#shared/nbfs/mod.ts'
import { assert, test } from '#test'
import { ZonedDateTime } from '#universal/dates/nbdt/mod.ts'
import type { ServiceNeedsResponseHost } from '../day/needsResponse.ts'
import type { FutureRoutesOptions } from '../future/mod.ts'
import { createNeedsYouHost, type NeedsYouOptions } from './host.ts'
import { piecesOf } from './pieces.ts'
import type { Reading } from './readings.ts'
import { NOW, reading, TOMORROW, waiting } from './testHelpers.ts'

/** The waiting list as Needs You sees it, with a record of what was cleared from it */
function fakeMessages(requests: NeedsResponseRequests['requests'], errors: string[] = []) {
  const cleared: string[] = []
  const gone = new Set<string>()
  const host = {
    requests: async () => ({
      requests: requests.filter(({ item }) => !gone.has(item.id)),
      records: [
        {
          key: 'k1',
          time: '2026-01-13T14:20:00Z',
          sender: 'John Smith',
          source: 'Slack',
          status: 'sky',
          summary: 'Room?',
        },
        {
          key: 'k2',
          time: '2026-01-13T14:25:00Z',
          sender: 'Jane Doe',
          source: 'Slack',
          status: 'owner',
          summary: 'Hi',
        },
      ],
      lastScanAt: '2026-01-13T15:39:00Z',
      scanning: false,
      errors,
    }),
    refreshIfStale: () => cleared.push('look'),
    scan: async () => {
      cleared.push('scan')
    },
    dismiss: async (id: string, version: string, how: string) => {
      cleared.push(`${how} ${id} ${version}`)
      gone.add(id)
    },
    undismiss: async (id: string) => {
      cleared.push(`back ${id}`)
      gone.delete(id)
    },
  }
  const add = (request: NeedsResponseRequests['requests'][number]) => void requests.push(request)
  return { cleared, add, host: host as unknown as ServiceNeedsResponseHost }
}

async function notebook<T>(
  options: Partial<NeedsYouOptions> & { readings?: Record<string, Reading> },
  run: (host: ReturnType<typeof createNeedsYouHost>, root: string, clock: { now: ZonedDateTime }) => Promise<T>,
) {
  const root = await mkdtemp(path.join(tmpdir(), 'sky-needs-you-'))
  const clock = { now: NOW }
  const { readings = {}, ...rest } = options
  try {
    const host = createNeedsYouHost({
      stateDir: path.join(root, 'state'),
      notebook: root,
      timeDir: path.join(root, 'time'),
      now: () => clock.now,
      owner: async () => 'Sam Owner',
      read: async (asks) => asks.map(({ id }) => readings[id.replace(/^(message|project):/, '')] ?? null),
      find: async () => [],
      ...rest,
    })
    return await run(host, root, clock)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}

test('createNeedsYouHost() gathers messages', async () => {
  const messages = fakeMessages(
    [
      waiting('pilot', 'Jane Doe', 'Can we start the pilot on Feb 1?'),
      waiting('quote', 'John Smith', 'Quote attached, need a yes by Thursday.'),
      waiting('build', '-', 'Nightly build finished.'),
      waiting('odd', 'Alex Roe', 'A long message that no model could read'),
      waiting('now', 'Pat Lee', 'The room is locked, can you call?', { urgency: 'high' }),
    ],
    ['Gmail (sam@example.com): 401 Unauthorized', 'Automatic replies paused. The model is offline.'],
  )
  const readings = {
    pilot: reading('{from} asked if the pilot can start Feb 1', { people: ['John Smith'] }),
    quote: reading('Accept the quote from {from}?', {
      kind: 'decision',
      due: '2026-01-15',
      answers: [
        { short: 'Yes', says: 'Yes, go ahead.' },
        { short: 'No', says: 'Not this time.' },
      ],
    }),
    build: reading('The nightly build finished', { kind: 'none' }),
    now: reading('{from} is locked out and asks you to call'),
  }
  await notebook(
    {
      messages: messages.host,
      readings,
      links: async () => (name) => (name === 'Jane Doe' ? '/people/jane-doe' : null),
    },
    async (host) => {
      const first = await host.report()
      await host.settled()
      const report = await host.report()
      assert({
        given: 'five new messages',
        should: 'say how many are being read, and list nothing half-read',
        actual: [first.items, first.reading, report.reading],
        expected: [[], 5, 0],
      })
      assert({
        given: 'the same messages once read',
        should: 'put what has a date first, say each in a sentence and link the names Sky has a page for',
        actual: report.items.map(({ id, kind, line, due, urgent }) => [
          id,
          kind,
          line.text,
          line.names,
          due?.text,
          urgent,
        ]),
        expected: [
          ['message:quote', 'decision', 'Accept the quote from John Smith?', [], 'by Thu', false],
          [
            'message:pilot',
            'response',
            'Jane Doe asked if the pilot can start Feb 1.',
            [{ name: 'Jane Doe', href: '/people/jane-doe' }],
            undefined,
            false,
          ],
          ['message:odd', 'response', 'Alex Roe: A long message that no model could read.', [], undefined, false],
          ['message:now', 'response', 'Pat Lee is locked out and asks you to call.', [], undefined, true],
        ],
      })
      assert({
        given: 'a notice, a message no model could read, an account that signed out and a reply Sky gave',
        should: 'name each apart from the list',
        actual: [
          report.quiet.map(({ id, line, why }) => [id, line.text, why]),
          report.unread,
          report.failed,
          report.handled.map(({ line }) => line.text),
          report.checked,
        ],
        expected: [
          [['message:build', 'The nightly build finished.', 'Slack, Tuesday']],
          1,
          [
            {
              source: 'Gmail',
              says: 'Sky couldn’t read Gmail for sam@example.com.',
              href: '/settings/connections/google',
            },
          ],
          ['Answered John Smith in Slack.'],
          '2026-01-13T15:39:00Z',
        ],
      })

      const wanted = await host.bringBack('message:build')
      assert({
        given: 'a notice the owner puts on the page',
        should: 'list it and keep it there',
        actual: [
          wanted.items.find(({ id }) => id === 'message:build')?.line.text,
          wanted.quiet.length,
          (await host.report()).items.length,
        ],
        expected: ['The nightly build finished.', 0, 5],
      })

      const counted = [...messages.cleared]
      await host.report({ look: true })
      assert({
        given: 'the sidebar’s count, then the open page',
        should: 'go through the conversations again only for the page',
        actual: [counted, messages.cleared],
        expected: [[], ['look']],
      })
    },
  )
})

test('createNeedsYouHost() sets things aside', async () => {
  const messages = fakeMessages([
    waiting('pilot', 'Jane Doe', 'Can we start?'),
    waiting('quote', 'John Smith', 'Quote attached.'),
    waiting('lunch', 'Alex Roe', 'Lunch?'),
  ])
  const readings = Object.fromEntries(
    ['pilot', 'quote', 'lunch'].map((id) => [id, reading(`{from} asked about the ${id}`)]),
  )
  await notebook({ messages: messages.host, readings }, async (host, _, clock) => {
    await host.report()
    await host.settled()
    const later = await host.setAside('message:pilot', [{ id: 'pilot', version: 'v1' }], 'later')
    const ids = (report: { items: { id: string }[] }) => report.items.map(({ id }) => id)
    assert({
      given: 'a message put off until tomorrow',
      should: 'leave the page with a way back, and stay in the day’s list',
      actual: [ids(later), later.aside.map(({ id, line, why }) => [id, line.text, why]), messages.cleared],
      expected: [
        ['message:quote', 'message:lunch'],
        [['message:pilot', 'Jane Doe asked about the pilot.', 'comes back tomorrow']],
        [],
      ],
    })

    const notMine = await host.setAside('message:quote', [{ id: 'quote', version: 'v1' }], 'not-mine')
    const done = await host.setAside('message:lunch', [{ id: 'lunch', version: 'v1' }], 'done')
    assert({
      given: 'one that is not for the owner and one already answered',
      should: 'clear both from the day’s list too, and keep only the first to bring back',
      actual: [ids(done), notMine.aside.length, done.aside.map(({ why }) => why), messages.cleared],
      expected: [
        [],
        2,
        ['comes back tomorrow', 'you said it’s not for you'],
        ['dismissed quote v1', 'responded lunch v1'],
      ],
    })

    const back = await host.bringBack('message:lunch')
    const again = await host.bringBack('message:lunch').then(
      () => 'done twice',
      ({ status }) => status,
    )
    assert({
      given: 'an answered one brought back, then asked for once more',
      should: 'return it to both lists, and say it is already there',
      actual: [ids(back), messages.cleared.at(-1), again],
      expected: [['message:lunch'], 'back lunch', 404],
    })

    clock.now = TOMORROW
    assert({
      given: 'the next day',
      should: 'bring back what was put off',
      actual: ids(await host.report()),
      expected: ['message:pilot', 'message:lunch'],
    })

    const stale = await host.setAside('message:pilot', [{ id: 'pilot', version: 'v0' }], 'later').then(
      () => 'accepted',
      ({ status }) => status,
    )
    assert({ given: 'an outdated page', should: 'change nothing', actual: stale, expected: 409 })
  })
})

test('createNeedsYouHost() asks for the rest of what is open', async () => {
  const project = {
    id: 'atlas',
    title: 'Atlas',
    state: 'active',
    revision: 'r1',
    updated: '2026-01-12 10:00',
    sky: { decisionPolicies: { c: { mode: 'delegate' } } },
    activities: [
      {
        id: 'a',
        kind: 'decision',
        state: 'open',
        title: 'Launch in one city or in all of them?',
        notes: '',
        recommendation: '',
      },
      { id: 'b', kind: 'decision', state: 'done', title: 'Settled' },
      { id: 'c', kind: 'decision', state: 'open', title: 'Choose the pilot scope' },
      { id: 'd', kind: 'action', state: 'open', title: 'Not a question' },
    ],
  } as unknown as WorkstreamRecord
  const decision = (name: string, title: string, target: string | null) => ({
    name,
    title,
    target,
    state: 'open',
    revision: 'd1',
  })
  const option = (title: string) => ({ title, short: title, why: `Because ${title}` })
  const decisions = {
    store: {
      report: async () => ({
        today: '2026-01-13',
        decisions: [
          decision('renew-lumen', 'Renew Lumen', '2026-01-12'),
          decision('new-office', 'New office', null),
          { ...decision('old', 'Old one', null), state: 'inForce' },
        ],
      }),
      notebook: () => null,
    },
    wizard: {
      weighing: async (name: string) =>
        name === 'renew-lumen'
          ? {
              run: 'run-1',
              plan: {
                frame: 0,
                frames: [{ title: 'Renew Lumen for one year or two?', why: '' }],
                options: [option('One year'), option('Two years')],
                guide: { assessment: { pick: 1, why: 'Two years costs less.' }, questions: [] },
              },
              answers: {},
            }
          : null,
    },
    review: { view: async () => ({ suggestions: [{ name: 'new-office' }] }) },
  } as unknown as FutureRoutesOptions
  const draft = (id: string, chat: string, status = 'needs_review') =>
    ({
      id,
      title: `The ${id} answer.`,
      revision: 'o1',
      status,
      conversation: { target: { medium: 'Beeper', account: 'a', chat } },
    }) as unknown as OutboxRecord
  const agents = {
    list: async () => ({
      agents: [
        {
          key: 'milo',
          name: 'Milo',
          registration: 'g1',
          status: 'stopped',
          maintenance: [{ id: 'u1', state: 'decision' }],
        },
      ],
    }),
  } as unknown as AgentsHost
  const messages = fakeMessages([
    { ...waiting('chat', 'Jane Doe', 'Dinner?'), target: { medium: 'Beeper', chat: 'one' } },
  ] as NeedsResponseRequests['requests'])
  await notebook(
    {
      messages: messages.host,
      readings: {
        chat: reading('{from} asked about dinner'),
        'atlas:a': reading('Launch Atlas in one city or in all?', { kind: 'decision' }),
      },
      projects: async () => [project, { ...project, id: 'done', state: 'completed' }],
      decisions,
      outbox: {
        report: async () =>
          ({ items: [draft('dinner', 'one'), draft('venue', 'two'), draft('sent', 'three', 'sent')] }) as never,
      },
      agents,
    },
    async (host) => {
      await host.report()
      await host.settled()
      const { items } = await host.report()
      assert({
        given: 'an active project, two open decisions, prepared replies and an agent that needs an answer',
        should: 'list what only the owner can settle, once each',
        actual: items.map(({ id, kind, type, line, due }) => [id, kind, type, line.text, due?.text]),
        expected: [
          ['decision:renew-lumen', 'decision', 'decision', 'Renew Lumen for one year or two?', 'was due yesterday'],
          ['message:chat', 'response', 'message', 'Jane Doe asked about dinner.', undefined],
          ['project:atlas:a', 'decision', 'project', 'Launch Atlas in one city or in all?', undefined],
          ['project:atlas:c', 'decision', 'project', 'Choose the pilot scope.', undefined],
          ['decision:new-office', 'decision', 'page', 'It looks like you already decided on “New office”.', undefined],
          ['update:milo:u1', 'direction', 'page', 'Milo needs your answer to finish its update.', undefined],
          ['outbox:venue', 'review', 'page', 'Sky has a reply ready: The venue answer.', undefined],
        ],
      })
      const renew = items.find(({ id }) => id === 'decision:renew-lumen')
      assert({
        given: 'a decision that was weighed with Sky',
        should: 'offer its options, mark the pick the owner has already seen, and carry the day to record it on',
        actual: renew?.type === 'decision' && [renew.options, renew.day],
        expected: [[option('One year'), { ...option('Two years'), suggested: 'Two years costs less.' }], '2026-01-13'],
      })
    },
  )
})

test('createNeedsYouHost() lists an ask once, however often it was sent', async () => {
  const at = (receivedAt: string) => ({ receivedAt })
  const messages = fakeMessages([
    { ...waiting('nudge', 'John Smith', 'Did you see this?', at('2026-01-13T15:00:00Z')), conversation: 'thread' },
    {
      ...waiting('lease', 'Jane Doe', 'Can you approve the lease?', at('2026-01-12T15:00:00Z')),
      conversation: 'thread',
    },
    waiting('elsewhere', 'Jane Doe', 'The lease, please?', at('2026-01-13T14:00:00Z')),
    waiting('other', 'Alex Roe', 'Can you approve the lease?', at('2026-01-13T13:00:00Z')),
  ])
  const line = '{from} needs your approval of the lease'
  const readings = {
    nudge: reading(line, { kind: 'review' }),
    lease: reading(line, { kind: 'review', due: '2026-01-15' }),
    elsewhere: reading(line, { kind: 'review' }),
    other: reading(line, { kind: 'review' }),
  }
  await notebook({ messages: messages.host, readings }, async (host) => {
    await host.report()
    await host.settled()
    const { items } = await host.report()
    const row = items[0]!
    assert({
      given: 'an ask with a reminder in its thread and again elsewhere, and the same one from someone else',
      should:
        'be one row that names who asked, answers the newest message and keeps the deadline, and leave the other alone',
      actual: items.map((need) => [
        need.id,
        need.line.text,
        need.due?.text,
        need.type === 'message' && [need.message.id, (need.repeats ?? []).map(({ id }) => id)],
      ]),
      expected: [
        ['message:lease', 'Jane Doe needs your approval of the lease.', 'by Thu', ['nudge', ['elsewhere', 'lease']]],
        ['message:other', 'Alex Roe needs your approval of the lease.', undefined, ['other', []]],
      ],
    })

    const later = await host.setAside(row.id, piecesOf(row), 'later')
    await messages.host.dismiss('elsewhere', 'v1', 'responded')
    const fewer = await host.report()
    messages.add({
      ...waiting('third', 'Jane Doe', 'Last call on the lease.', at('2026-01-13T16:00:00Z')),
      conversation: 'thread',
    })
    readings['third' as keyof typeof readings] = reading(line, { kind: 'review' })
    await host.report()
    await host.settled()
    const nudged = await host.report()
    const ids = (report: typeof later) => report.items.map(({ id }) => id)
    assert({
      given: 'the row put off, then one reminder answered elsewhere, then a new reminder',
      should: 'stay away with less in it, and come back with more',
      actual: [ids(later), ids(fewer), ids(nudged)],
      expected: [['message:other'], ['message:other'], ['message:lease', 'message:other']],
    })

    messages.cleared.length = 0
    const back = nudged.items[0]!
    await host.setAside(back.id, piecesOf(back), 'done')
    const cleared = messages.cleared.splice(0)
    await host.bringBack(back.id)
    assert({
      given: 'the row marked as answered, then brought back',
      should: 'clear every message in it, count one answer, and return them all',
      actual: [cleared, messages.cleared.splice(0)],
      expected: [
        ['responded third v1', 'dismissed nudge v1', 'dismissed lease v1'],
        ['back third', 'back nudge', 'back lease'],
      ],
    })

    await messages.host.dismiss('third', 'v1', 'responded')
    messages.cleared.length = 0
    await host.setAside(back.id, piecesOf(back), 'done')
    assert({
      given: 'a reply sent to its newest message, which counted then',
      should: 'clear the ones before it without counting a second answer',
      actual: [messages.cleared, ids(await host.report())],
      expected: [['dismissed nudge v1', 'dismissed lease v1'], ['message:other']],
    })
  })
})

test('createNeedsYouHost() before the day is started', async () => {
  const messages = fakeMessages([waiting('venue', 'Jane Doe', 'Is the venue fine? I need to know by 11.')])
  const readings = { venue: reading('{from} asked about the venue', { due: '2026-01-14 11:00' }) }
  await notebook({ messages: messages.host, readings }, async (host, _, clock) => {
    await host.report()
    await host.settled()
    const seen = async (at: string) => {
      clock.now = new ZonedDateTime(at, NOW.timezone)
      const { today, items } = await host.report()
      return [today, items[0]?.due?.text, items[0]?.urgent]
    }
    assert({
      given: 'something due at 11:00, seen late at night and again in the morning, before that day is started',
      should: 'be tomorrow’s for the night, and call it today’s in the morning',
      actual: [await seen('2026-01-13 25:30'), await seen('2026-01-13 33:30')],
      expected: [
        ['2026-01-13', 'by tomorrow', false],
        ['2026-01-14', 'by 11:00', true],
      ],
    })
  })

  const noDay = () => {
    throw new Error('no day has been started')
  }
  const unready = { ...messages.host, requests: noDay, refreshIfStale: noDay, scan: noDay }
  await notebook({ messages: unready, now: noDay }, async (host) => {
    const { begun, items, failed, checked } = await host.report({ look: true })
    const refused = await host.check().catch((error: Error) => error.message)
    assert({
      given: 'a new notebook without a first day',
      should: 'open the page without looking for messages, and say when that starts',
      actual: [begun, items, failed, checked, refused],
      expected: [false, [], [], null, 'Start your first day, and Sky will look for what needs you.'],
    })
  })
})

test('createNeedsYouHost() keeps the page up when one source is out of reach', async () => {
  const messages = fakeMessages([waiting('pilot', 'Jane Doe', 'Can we start?')])
  await notebook(
    {
      messages: messages.host,
      readings: { pilot: reading('{from} asked if it can start') },
      projects: async () => {
        throw new Error('EACCES')
      },
    },
    async (host) => {
      await host.report()
      await host.settled()
      const { items, failed } = await host.report()
      assert({
        given: 'projects that cannot be read',
        should: 'list the rest and name what is missing',
        actual: [items.length, failed],
        expected: [1, [{ source: 'Projects', says: 'Sky couldn’t read your projects.' }]],
      })
    },
  )
})

test('createNeedsYouHost() follows a promise through the day’s to-dos', async () => {
  const commitment = { day: '2026-01-10', words: 'Send the signed quote', to: 'Jane Doe' }
  await notebook(
    {
      find: async () => [
        {
          commitment: 0,
          line: 'You promised {to} the signed quote',
          todo: 'Send Jane Doe the quote',
          personal: false,
          due: '2026-01-14',
        },
        {
          commitment: 1,
          line: 'You promised {to} a photo',
          todo: 'Send Alex Roe a photo',
          personal: true,
          due: '2026-02-20',
        },
      ],
    },
    async (host, root, clock) => {
      const day = async (ymd: string, item: string) => {
        const file = path.join(root, 'time', dayFile(ymd))
        await mkdir(path.dirname(file), { recursive: true })
        await writeFile(file, `# ${ymd}\n\n## Professional Todos\n\n- ${item}\n`)
      }
      const file = path.join(root, 'time', path.dirname(dayFile(commitment.day)), 'summary.md')
      await mkdir(path.dirname(file), { recursive: true })
      await writeFile(
        file,
        `# Summary\n\n## Commitments Made\n\n| What | To | When |\n| --- | --- | --- |\n| ${commitment.words} | ${commitment.to} | |\n| Send a photo | Alex Roe | |\n`,
      )
      await host.report()
      await host.settled()
      const [promise, ...more] = (await host.report()).items
      assert({
        given: 'one promise due tomorrow and one due next month',
        should: 'ask about the first, with the words it stands on',
        actual: [
          promise.line.text,
          promise.due?.text,
          promise.type === 'promise' && [promise.words, promise.day, promise.todo, promise.list],
          more,
        ],
        expected: [
          'You promised Jane Doe the signed quote.',
          'by tomorrow',
          ['Send the signed quote', '2026-01-10', 'Send Jane Doe the quote', 'Professional'],
          [],
        ],
      })

      await day('2026-01-13', 'Send Jane Doe the quote')
      const added = await host.setAside(promise.id, piecesOf(promise), 'today')
      clock.now = TOMORROW
      await day('2026-01-14', 'Something else')
      const left = await host.report()
      await day('2026-01-13', '~~Send Jane Doe the quote~~')
      const kept = await host.report()
      assert({
        given: 'its to-do, first left open overnight and then checked off',
        should: 'bring the promise back only while the to-do was neither done nor carried over',
        actual: [added.items.length, added.aside.map(({ why }) => why), left.items.length, kept.items.length],
        expected: [0, ['on Today'], 1, 0],
      })
    },
  )
})
