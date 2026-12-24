import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import * as path from 'node:path'
import { assert, test } from '#test'
import { type Ask, createReadings } from './readings.ts'
import { NOW, reading } from './testHelpers.ts'

const ask = (id: string, version = 'v1', conversation = id): Ask => ({
  id,
  version,
  conversation,
  from: `Sender of ${conversation}`,
  where: 'Slack',
  at: '2026-01-13 08:00',
  evidence: `${id} ${version}`,
})

test('createReadings() reads what can be one ask side by side', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'sky-needs-you-'))
  try {
    const calls: [string, string[]][][] = []
    const readings = createReadings({
      file: path.join(dir, 'readings.json'),
      owner: async () => 'Sam Owner',
      now: () => NOW,
      read: async (asks) => {
        calls.push(asks.map(({ id, listed = [] }) => [id, listed]))
        return asks.map(({ conversation }) => reading(`{from} asked about ${conversation}`))
      },
    })
    const others = Array.from({ length: 7 }, (_, at) => ask(`other-${at}`))
    const elsewhere = { ...ask('elsewhere'), from: 'Sender of thread' }
    const known = [ask('lease', 'v1', 'thread'), ...others, ask('nudge', 'v1', 'thread'), elsewhere]
    await readings.of(known)
    await readings.settled()
    await readings.of([...known, ask('again', 'v1', 'thread'), ask('new')])
    await readings.settled()
    assert({
      given: 'a request with a reminder further down and one from the same person elsewhere, then another reminder',
      should: 'read those side by side, and tell the later reminder how the ask is listed already',
      actual: calls.map((batch) => batch.filter(([id]) => !id.startsWith('other-'))),
      expected: [
        [
          ['lease', []],
          ['nudge', []],
          ['elsewhere', []],
        ],
        [],
        [
          ['again', ['{from} asked about thread', '{from} asked about elsewhere']],
          ['new', []],
        ],
      ],
    })
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('createReadings()', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'sky-needs-you-'))
  try {
    const calls: string[][] = []
    let broken = false
    const create = () =>
      createReadings({
        file: path.join(dir, 'readings.json'),
        owner: async () => 'Sam Owner',
        now: () => NOW,
        read: async (asks) => {
          calls.push(asks.map(({ evidence }) => String(evidence)))
          if (broken) throw new Error('offline')
          return asks.map(({ evidence }) =>
            reading(`{from} asked about ${evidence}`, {
              due: 'end of the week',
              answers: [{ short: 'Yes', says: 'Yes, go ahead.' }],
            }),
          )
        },
      })
    const readings = create()
    const many = Array.from({ length: 10 }, (_, at) => ask(`ask-${at}`))
    const first = await readings.of(many)
    const twice = await readings.of(many)
    await readings.settled()
    const after = await readings.of(many)
    assert({
      given: 'ten new requests, asked about twice while they are being read',
      should: 'read each once, a handful at a time, and hold them back until then',
      actual: [
        first.ready.size,
        first.reading.size,
        twice.reading.size,
        calls.map((call) => call.length),
        after.ready.size,
      ],
      expected: [0, 10, 10, [8, 2], 10],
    })
    assert({
      given: 'a deadline that is not a date, and one answer to a question that is not a choice',
      should: 'keep neither',
      actual: after.ready.get('ask-0'),
      expected: reading('{from} asked about ask-0 v1'),
    })

    const reopened = create()
    const newer = await reopened.of([ask('ask-0', 'v2'), ask('ask-1')])
    assert({
      given: 'a new message in one conversation after a restart',
      should: 'keep its last sentence on the page meanwhile, and read only that one again',
      actual: [newer.ready.get('ask-0')?.line, newer.reading.size, newer.ready.size],
      expected: ['{from} asked about ask-0 v1', 0, 2],
    })
    await reopened.settled()
    assert({
      given: 'the new message once it is read',
      should: 'replace the sentence',
      actual: [calls.at(-1), (await reopened.of([ask('ask-0', 'v2')])).ready.get('ask-0')?.line],
      expected: [['ask-0 v2'], '{from} asked about ask-0 v2'],
    })

    broken = true
    await reopened.of([ask('ask-99')])
    await reopened.settled()
    const before = calls.length
    const failed = await reopened.of([ask('ask-99')])
    assert({
      given: 'a request the model could not read',
      should: 'let the page show it unread instead of asking again at once',
      actual: [failed.ready.size, failed.reading.size, calls.length - before],
      expected: [0, 0, 0],
    })
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
