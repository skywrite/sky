import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import * as os from 'node:os'
import * as path from 'node:path'
import { writeChatLog } from '#shared/models/Chat/ChatStore/logFile.ts'
import { type ContextTurnLog, serializeContextLog } from '#shared/models/Chat/document/ContextLog/mod.ts'
import { dayDir } from '#shared/nbfs/mod.ts'
import { assert, test } from '#test'
import { PlainDate } from '#universal/dates/nbdt/mod.ts'
import { gatherMemoryUsage, memoryDeliveries } from './usage.ts'

const TODAY = new PlainDate('2026-06-01')

test('gatherMemoryUsage - counts shipped memory docs from saved chats, skipping cut ones', async () => {
  const timeDir = await mkdtemp(path.join(os.tmpdir(), 'memory-usage-'))
  try {
    const log: ContextTurnLog[] = [
      {
        turn: 1,
        queries: [],
        universe: [
          { path: 'ai/memory/big-deck.md', tokens: 40, score: 12 },
          { path: 'ai/memory/stale-note.md', tokens: 40, score: 1, cut: 'floor' },
          { path: 'time/2026/05/25-31/05-30/day.md', tokens: 900, score: 9 },
        ],
      },
      {
        turn: 2,
        queries: [],
        diff: [{ path: 'ai/memory/big-deck.md', tokens: 40, score: 14 }],
      },
    ]
    const chatsDir = path.join(timeDir, dayDir(TODAY.addDays(-2)), 'actions', 'ai-chats')
    await mkdir(chatsDir, { recursive: true })
    await writeFile(path.join(chatsDir, '09-00_Atlas-Chat.md'), `# Chat\n${serializeContextLog(log)}`)

    const report = await gatherMemoryUsage({ timeDir, chatLogDir: `${timeDir}.logs`, today: TODAY, days: 7 })
    assert({
      given: 'one saved chat shipping a memory twice and cutting another',
      should: 'count only the shipped memory, with the chat day as lastShipped',
      actual: {
        chatsScanned: report.chatsScanned,
        bigDeck: report.usage.get('big-deck'),
        staleNote: report.usage.get('stale-note'),
      },
      expected: {
        chatsScanned: 1,
        bigDeck: { ships: 2, lastShipped: TODAY.addDays(-2).toString() },
        staleNote: undefined,
      },
    })
  } finally {
    await rm(timeDir, { recursive: true, force: true })
  }
})

test('gatherMemoryUsage - empty window reports zero scanned, not zero usage', async () => {
  const timeDir = await mkdtemp(path.join(os.tmpdir(), 'memory-usage-'))
  try {
    const report = await gatherMemoryUsage({ timeDir, chatLogDir: `${timeDir}.logs`, today: TODAY, days: 7 })
    assert({
      given: 'a time tree with no chats at all',
      should: 'report nothing scanned so callers treat usage as unknown',
      actual: { chatsScanned: report.chatsScanned, size: report.usage.size },
      expected: { chatsScanned: 0, size: 0 },
    })
  } finally {
    await rm(timeDir, { recursive: true, force: true })
  }
})

test("gatherMemoryUsage - reads a chat's log from its log file", async () => {
  const timeDir = await mkdtemp(path.join(os.tmpdir(), 'memory-usage-'))
  const chatLogDir = `${timeDir}.logs`
  try {
    const chatsDir = path.join(timeDir, dayDir(TODAY.addDays(-1)), 'actions', 'ai-chats')
    await mkdir(chatsDir, { recursive: true })
    const chat = path.join(chatsDir, '09-00_Atlas-Chat.md')
    // A chat saved since its log left the transcript: the file holds the conversation alone.
    await writeFile(chat, '# Chat\n\n## Conversation\n')
    await writeChatLog(chat, { baseDir: path.dirname(timeDir), chatLogDir }, [
      { turn: 1, queries: [], universe: [{ path: 'ai/memory/big-deck.md', tokens: 40, score: 12 }] },
    ])

    const report = await gatherMemoryUsage({ timeDir, chatLogDir, today: TODAY, days: 7 })
    assert({
      given: 'a saved chat whose transcript carries no log, with its log file shipping a memory once',
      should: 'count the ship from the log file',
      actual: { chatsScanned: report.chatsScanned, bigDeck: report.usage.get('big-deck') },
      expected: { chatsScanned: 1, bigDeck: { ships: 1, lastShipped: TODAY.addDays(-1).toString() } },
    })
  } finally {
    await rm(timeDir, { recursive: true, force: true })
    await rm(chatLogDir, { recursive: true, force: true })
  }
})

test('memoryDeliveries - first delivery, later additions and overlapping logs', () => {
  const first = { path: 'ai/memory/first.md', tokens: 12 }
  const later = { path: 'ai/memory/later.md', tokens: 7 }
  const next = { path: 'ai/memory/next.md', tokens: 3 }
  assert({
    given: 'a cut document admitted later, duplicate records, and a lookalike path',
    should: 'count each exposure once per turn, including a re-admission',
    actual: memoryDeliveries([
      {
        turn: 1,
        queries: [],
        universe: [first, { ...later, cut: 'budget' }, { path: 'notes/ai/memory/other.md', tokens: 9 }],
      },
      { turn: 2, queries: [], diff: [next], added: [later, next] },
      { turn: 2, queries: [], added: [later] },
      { turn: 3, queries: [], added: [first] },
    ]),
    expected: [
      { turn: 1, slug: 'first', tokens: 12, channel: 'initial' },
      { turn: 2, slug: 'next', tokens: 3, channel: 'addition' },
      { turn: 2, slug: 'later', tokens: 7, channel: 'addition' },
      { turn: 3, slug: 'first', tokens: 12, channel: 'addition' },
    ],
  })
})
