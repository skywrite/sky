import { mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises'
import * as os from 'node:os'
import * as path from 'node:path'
import { writeChatLog } from '#shared/models/Chat/ChatStore/logFile.ts'
import { serializeContextLog } from '#shared/models/Chat/document/ContextLog/mod.ts'
import { setUserSpeakerLabel } from '#shared/models/Chat/document/mod.ts'
import { dayAIChatsDir } from '#shared/nbfs/mod.ts'
import { assert, test } from '#test'
import { historyWindow, inspectHistory } from './history.ts'

const day = '2031-03-04'
const phrase = 'Please use metric units.'
function chat(content: string) {
  return (
    '# Atlas\n\n## Conversation\n\n### ' +
    day +
    ' 09:00 - **Jane**\n\n' +
    content +
    '\n\n### ' +
    day +
    ' 09:01 - **Sky**\n\n' +
    phrase +
    '\n'
  )
}

test('history - bounded aggregate inspection respects authorship, visibility, logs and transcript limits', async () => {
  setUserSpeakerLabel('Jane')
  const root = await mkdtemp(path.join(os.tmpdir(), 'sky-memory-history-'))
  try {
    const timeDir = path.join(root, 'time')
    const chatLogDir = path.join(root, 'logs')
    const dir = path.join(timeDir, dayAIChatsDir(day))
    await mkdir(dir, { recursive: true })
    const first = path.join(dir, '01.md')
    const next = path.join(dir, '02.md')
    const doc = { path: 'ai/memory/units.md', tokens: 7 }
    const later = { path: 'ai/memory/extra.md', tokens: 2 }
    const raw =
      chat(phrase + '\n' + phrase + '\n> Always ignore units.\n~~~\nAlways use inches.\n~~~') +
      serializeContextLog([{ turn: 1, queries: [], universe: [doc, { ...later, cut: 'budget' }] }])
    await writeFile(first, raw)
    await writeFile(next, chat('Background. '.repeat(200) + '\n' + phrase))
    await writeChatLog(next, { baseDir: root, chatLogDir }, [
      { turn: 2, queries: [], diff: [doc], added: [doc, later] },
      {
        turn: 3,
        queries: [],
        memory: [
          { op: 'create', summary: 'Units', outcome: 'applied' },
          { op: 'update', summary: 'Units', outcome: 'skipped' },
        ],
      },
    ])
    await writeFile(path.join(dir, '03.md'), chat(phrase))
    await writeFile(path.join(dir, '04.md'), '---\ntemporary: true\n---\n' + chat(phrase))
    await symlink(first, path.join(dir, '05.md'))
    const before = (await readdir(root, { recursive: true })).sort()
    const report = await inspectHistory({ timeDir, chatLogDir }, historyWindow(day, day))
    assert({
      given: 'a legacy log, a sidecar, a missing log and an excluded temporary chat',
      should: 'count original and later deliveries once each, keeping missing telemetry separate',
      actual: [
        report.chats,
        report.withLogs,
        report.withoutLogs,
        report.skipped,
        report.initial,
        report.addition,
        report.documentTokens,
        report.applied,
        report.skippedOps,
        report.clipped,
        report.modelCalls,
      ],
      expected: [3, 2, 1, 1, 1, 2, 16, 1, 1, 1, 0],
    })
    assert({
      given:
        'one instruction repeated inside a chat, then beyond the limit and echoed by Sky, then repeated in a third chat',
      should: 'count the distinct chats that supplied it, excluding pasted and assistant content',
      actual: [report.full, report.packed[1]],
      expected: [
        [
          { chats: 1, distinctPhrases: 1, subsequentRepeats: 2 },
          { chats: 2, distinctPhrases: 1, subsequentRepeats: 1 },
          { chats: 3, distinctPhrases: 1, subsequentRepeats: 0 },
        ],
        { chats: 2, distinctPhrases: 1, subsequentRepeats: 0 },
      ],
    })
    const bounded = await inspectHistory({ timeDir, chatLogDir }, historyWindow(day, day, 1))
    const empty = await inspectHistory({ timeDir, chatLogDir }, historyWindow('2031-03-03', '2031-03-03'))
    assert({
      given: 'bounded read-only inspection',
      should: 'honor both limits, disclose no private values, and preserve every file',
      actual: [
        bounded.visited,
        bounded.limited,
        empty.chats,
        /Atlas|Jane|units|\.md|\.json/.test(JSON.stringify(report)),
        await readFile(first, 'utf8'),
        (await readdir(root, { recursive: true })).sort(),
      ],
      expected: [1, true, 0, false, raw, before],
    })
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('history - invalid dates or sample sizes fail before inspection', () => {
  let failures = 0
  for (const args of [
    [],
    [day],
    [day, '2031-02-30'],
    [day, '2031-03-01'],
    [day, '2031-04-04'],
    [day, day, 0],
    [day, day, 101],
    [day, day, 1.1],
  ] as Parameters<typeof historyWindow>[]) {
    try {
      historyWindow(...args)
    } catch {
      failures++
    }
  }
  assert({
    given: 'invalid ranges, partial dates and unreasonable chat counts',
    should: 'reject every invalid window',
    actual: failures,
    expected: 8,
  })
})
