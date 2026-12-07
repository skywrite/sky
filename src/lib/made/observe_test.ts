import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import * as path from 'node:path'
import { assert, test } from '#test'
import { MadeAttempts } from './attempts.ts'
import { askOf, observeMade } from './observe.ts'
import { MadeStore } from './store.ts'

const TURNS = [
  { role: 'user', content: 'what moved on Atlas this week?' },
  { role: 'assistant', content: 'Three things moved.' },
  {
    role: 'user',
    content: 'turn the Q4 numbers into a one-pager for the board\n\n[📎 q4.csv](/chat/files/2026-12-06/q4.csv)',
  },
]

async function fixture() {
  const root = await mkdtemp(path.join(tmpdir(), 'sky-made-observe-'))
  const store = new MadeStore(path.join(root, 'made'), () => '2026-12-06_084233')
  const attempts = new MadeAttempts()
  const warnings: string[] = []
  let tick = 1000
  const observe = observeMade({
    store,
    notebookDir: '/notebook',
    now: async () => '2026-12-06 08:42',
    clock: () => tick++,
    attempts,
    warn: (message) => warnings.push(message),
  })
  return { store, attempts, warnings, observe, dispose: () => rm(root, { recursive: true, force: true }) }
}

test('a make shows while it runs, then leaves a record with the chat and the words that asked for it', async () => {
  const f = await fixture()
  try {
    const input = { file: '/tmp/atlas-board-one-pager.md', title: 'Atlas board one-pager' }
    await f.observe('thread-1', { tool: 'markdown_pdf', callId: 'call-1', input, status: null }, TURNS)
    assert({
      given: 'a PDF run that has started',
      should: 'show it as being made, with what was asked',
      actual: f.attempts.list('making').map((attempt) => [attempt.title, attempt.thread, attempt.ask]),
      expected: [['Atlas board one-pager', 'thread-1', 'turn the Q4 numbers into a one-pager for the board']],
    })

    await f.observe(
      'thread-1',
      {
        tool: 'markdown_pdf',
        callId: 'call-1',
        input,
        output: { success: true, pdfPath: '/Users/jane/Desktop/atlas-board-one-pager.pdf', missingImages: [] },
        status: 'success',
      },
      TURNS,
    )
    const [record] = await f.store.list()
    assert({
      given: 'the same run, finished',
      should: 'stop showing it as being made and keep one record of the PDF',
      actual: [f.attempts.list('making').length, record],
      expected: [
        0,
        {
          schema: 1,
          id: '2026-12-06_084233_Atlas-board-one-pager',
          kind: 'pdf',
          title: 'Atlas board one-pager',
          action: 'created',
          paths: ['/Users/jane/Desktop/atlas-board-one-pager.pdf'],
          created: '2026-12-06 08:42',
          at: 1001,
          ask: 'turn the Q4 numbers into a one-pager for the board',
          thread: 'thread-1',
          call: 'call-1',
          tool: 'markdown_pdf',
        },
      ],
    })
  } finally {
    await f.dispose()
  }
})

test('a mission leaves a record per file, each pointing at the day note by its place in the notebook', async () => {
  const f = await fixture()
  try {
    await f.observe(
      'thread-2',
      {
        tool: 'google_agent',
        callId: 'call-2',
        input: { mission: 'Build a launch budget' },
        output: {
          success: true,
          files: [
            {
              id: 'f1',
              title: 'Widget-V2 launch budget',
              url: 'https://docs.google.com/spreadsheets/d/f1/edit',
              kind: 'sheet',
              action: 'created',
            },
            {
              id: 'f2',
              title: 'Team-Survey results',
              url: 'https://docs.google.com/presentation/d/f2/edit',
              kind: 'slides',
              action: 'updated',
            },
          ],
          artifact: '/notebook/time/2026/W49/12-06/actions/google-docs/08-42_gsheet_Widget-V2-launch-budget.md',
        },
        status: 'success',
      },
      TURNS,
    )
    const records = (await f.store.list()).sort((a, b) => a.at - b.at)
    assert({
      given: 'a mission that created a sheet and changed a deck',
      should: 'keep both, in order, with the note path under the notebook and nothing listed as being made',
      actual: [records.map((record) => [record.kind, record.action, record.note]), f.attempts.list('making').length],
      expected: [
        [
          ['spreadsheet', 'created', 'time/2026/W49/12-06/actions/google-docs/08-42_gsheet_Widget-V2-launch-budget.md'],
          ['slides', 'updated', 'time/2026/W49/12-06/actions/google-docs/08-42_gsheet_Widget-V2-launch-budget.md'],
        ],
        0,
      ],
    })
  } finally {
    await f.dispose()
  }
})

test('a make that fails stays listed as stopped, and a record that cannot be kept never fails the chat', async () => {
  const f = await fixture()
  try {
    const input = { prompt: 'A lighthouse at dawn' }
    await f.observe('thread-3', { tool: 'ai_image', callId: 'call-3', input, status: null }, [])
    await f.observe(
      'thread-3',
      {
        tool: 'ai_image',
        callId: 'call-3',
        input,
        output: { success: false, error: 'The image service turned the request down.' },
        status: 'error',
      },
      [],
    )
    assert({
      given: 'an image run that reported failure, in a chat with no message yet',
      should: 'list it as stopped with the reason, keep no record, and name no ask',
      actual: [
        f.attempts.list('stopped').map((attempt) => [attempt.title, attempt.reason, attempt.ask]),
        await f.store.list(),
      ],
      expected: [[['A lighthouse at dawn', 'The image service turned the request down.', undefined]], []],
    })

    const broken = observeMade({
      store: { add: () => Promise.reject(new Error('disk is full')) } as unknown as MadeStore,
      notebookDir: '/notebook',
      now: async () => '2026-12-06 08:42',
      clock: () => 1,
      attempts: f.attempts,
      warn: (message) => f.warnings.push(message),
    })
    await broken(
      'thread-4',
      {
        tool: 'notion_new',
        callId: 'call-4',
        input: { title: 'Onboarding checklist' },
        output: { success: true, url: 'https://www.notion.so/p1', files: [] },
        status: 'success',
      },
      TURNS,
    )
    assert({
      given: 'a store that cannot write',
      should: 'warn and return, without throwing into the chat',
      actual: f.warnings,
      expected: ['[made] could not keep a record of notion_new: disk is full'],
    })
  } finally {
    await f.dispose()
  }
})

test("the ask is the person's latest message, without the files it carries", () => {
  assert({
    given:
      'a conversation ending in a message with an attached file, one with no user message, and a very long message',
    should: 'give the words alone, nothing, and the words cut with an ellipsis',
    actual: [
      askOf(TURNS),
      askOf([{ role: 'assistant', content: 'Hello.' }]),
      askOf([{ role: 'user', content: 'a'.repeat(2100) }])?.length,
    ],
    expected: ['turn the Q4 numbers into a one-pager for the board', undefined, 2000],
  })
})
