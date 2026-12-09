import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import * as path from 'node:path'
import { computePreviousRef, dayDir } from '#shared/nbfs/mod.ts'
import { assert, test } from '#test'
import { PlainDate } from '#universal/dates/nbdt/mod.ts'
import { explorerFileUrl, openSavedFiles, toNotebookRelativePath } from './openSavedFiles.ts'

const baseConfig = (
  overrides: Partial<{ dir: string; editor?: string; openSavedIn?: 'browser' | 'code' | 'none'; port: number }> = {},
) => ({
  dir: overrides.dir ?? '/home/jane/Sky',
  editor: overrides.editor ?? 'code',
  openSavedIn: overrides.openSavedIn,
  server: { port: overrides.port ?? 9999 },
})

test('openSavedFiles defaults to browser Explorer tabs with deduplicated, encoded local URLs on macOS', async () => {
  const runs: string[][] = []
  const result = await openSavedFiles(
    [
      'time/2031/W11/03-16/email_Jane_Atlas & Plan.md',
      '/home/jane/Sky/time/2031/W11/03-16/slack_Atlas_Launch?#.md',
      'time/2031/W11/03-16/email_Jane_Atlas & Plan.md',
    ],
    {
      platform: 'darwin',
      loadConfig: () => baseConfig({ port: 4321 }),
      run: async (command, args = []) => {
        runs.push([command, ...args])
        return { success: true, code: 0, stdout: '', stderr: '' }
      },
    },
  )

  assert({
    given: 'relative and absolute notebook paths with duplicates and URL punctuation',
    should: 'open distinct local Explorer URLs through macOS open',
    actual: [result, runs],
    expected: [
      { target: 'browser', opened: 2 },
      [
        [
          'open',
          'http://localhost:4321/explorer/time/2031/W11/03-16/email_Jane_Atlas%20%26%20Plan.md',
          'http://localhost:4321/explorer/time/2031/W11/03-16/slack_Atlas_Launch%3F%23.md',
        ],
      ],
    ],
  })
})

test('openSavedFiles opens each Explorer URL via openUrl on non-macOS platforms', async () => {
  const urls: string[] = []
  const result = await openSavedFiles(['time/2031/W11/03-16/a.md', 'time/2031/W11/03-16/b.md'], {
    platform: 'linux',
    loadConfig: () => baseConfig({ openSavedIn: 'browser', port: 5555 }),
    openUrl: async (url) => {
      urls.push(url)
    },
  })

  assert({
    given: 'browser mode on Linux',
    should: 'open each distinct Explorer URL through openUrl',
    actual: [result, urls],
    expected: [
      { target: 'browser', opened: 2 },
      [
        'http://localhost:5555/explorer/time/2031/W11/03-16/a.md',
        'http://localhost:5555/explorer/time/2031/W11/03-16/b.md',
      ],
    ],
  })
})

/** A message file under a day, as a capture names it, relative to the notebook. */
const messageFile = (ymd: string, name: string) =>
  `time/${dayDir(PlainDate.fromString(ymd))}/actions/messages/${name}.md`

test('openSavedFiles opens a saved message on its own page and any other file in the Explorer', async () => {
  const message = messageFile('2031-03-16', '09-00_slack_Jane-Doe-to-atlas_Launch review')
  const note = `time/${dayDir(PlainDate.fromString('2031-03-16'))}/actions/notes/Launch-notes.md`
  const urls: string[] = []
  const result = await openSavedFiles([message, note], {
    platform: 'linux',
    loadConfig: () => baseConfig({ port: 5555 }),
    openUrl: async (url) => {
      urls.push(url)
    },
  })

  assert({
    given: 'a saved message and a note from the same day',
    should: 'open the message at /<day>/messages/<its name> and the note in the Explorer',
    actual: [result, urls],
    expected: [
      { target: 'browser', opened: 2 },
      [
        'http://localhost:5555/2031-03-16/messages/09-00_slack_Jane-Doe-to-atlas_Launch%20review',
        `http://localhost:5555/explorer/${note}`,
      ],
    ],
  })
})

test('openSavedFiles opens a thread saved over several days once, at its newest day', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'sky-open-saved-'))
  const save = async (relative: string, yaml: string) => {
    await mkdir(path.dirname(path.join(root, relative)), { recursive: true })
    await writeFile(path.join(root, relative), `---\n${yaml}\n---\n\n## 2031-03-10 09:00 - **Jane Doe**\n\nHello.\n`)
  }
  // A Slack thread over two days, tied by its follow
  const slack1 = messageFile('2031-03-10', '09-00_slack_Jane-Doe-to-atlas_Launch-review')
  const slack2 = messageFile('2031-03-11', '08-15_slack_Sam-Rivera-to-atlas_Rollback-test-passed')
  await save(slack1, 'medium: Slack\nfollow: 2031-03-10_atlas_launch-review')
  await save(slack2, 'medium: Slack\nfollow: 2031-03-10_atlas_launch-review')
  // An email thread over two days, tied only by the later day's `previous:`
  const email1 = messageFile('2031-03-10', '10-30_email_Priya-Shah_Contract-draft')
  const email2 = messageFile('2031-03-12', '07-45_email_Priya-Shah_Re-Contract-draft')
  await save(email1, 'medium: Email')
  await save(email2, `medium: Email\nprevious: ${computePreviousRef(email1, PlainDate.fromString('2031-03-12'))}`)
  // A messenger chat keeps a page per day, though both days carry the same chat
  const chat1 = messageFile('2031-03-10', '18-00_signal_Alex')
  const chat2 = messageFile('2031-03-11', '19-30_signal_Alex')
  await save(chat1, 'medium: Signal\nchat: signal-chat-1')
  await save(chat2, 'medium: Signal\nchat: signal-chat-1')
  const saved = [slack1, slack2, email1, email2, chat1, chat2]

  const urls: string[] = []
  const inBrowser = await openSavedFiles(saved, {
    platform: 'linux',
    loadConfig: () => baseConfig({ dir: root, port: 5555 }),
    openUrl: async (url) => {
      urls.push(url)
    },
  })
  const edited: string[] = []
  const inEditor = await openSavedFiles(saved, {
    loadConfig: () => baseConfig({ dir: root, openSavedIn: 'code' }),
    openInEditor: async (files) => {
      edited.push(...files.map((item) => path.relative(root, item.file)))
    },
  })

  assert({
    given: 'a Slack thread and an email thread each saved as two days, and a messenger chat of two days',
    should:
      'open each thread once at its newest day and the chat a page per day, while the editor still gets every file',
    actual: [inBrowser, urls, inEditor, edited],
    expected: [
      { target: 'browser', opened: 4 },
      [
        'http://localhost:5555/2031-03-11/messages/08-15_slack_Sam-Rivera-to-atlas_Rollback-test-passed',
        'http://localhost:5555/2031-03-12/messages/07-45_email_Priya-Shah_Re-Contract-draft',
        'http://localhost:5555/2031-03-10/messages/18-00_signal_Alex',
        'http://localhost:5555/2031-03-11/messages/19-30_signal_Alex',
      ],
      { target: 'code', opened: 6 },
      saved,
    ],
  })
  await rm(root, { recursive: true, force: true })
})

test('openSavedFiles opens absolute file paths in the configured code editor when set to code', async () => {
  const editorCalls: Array<{ files: Array<{ file: string }>; editor?: string }> = []
  const result = await openSavedFiles(
    ['time/2031/W11/03-16/email_Jane_Atlas.md', '/home/jane/Sky/time/2031/W11/03-16/slack_Atlas.md'],
    {
      loadConfig: () => baseConfig({ openSavedIn: 'code', editor: 'cursor' }),
      openInEditor: async (files, editor) => {
        editorCalls.push({ files, editor })
      },
    },
  )

  assert({
    given: 'openSavedIn set to code with cursor configured',
    should: 'open the resolved disk paths in that editor',
    actual: [result, editorCalls],
    expected: [
      { target: 'code', opened: 2 },
      [
        {
          files: [
            { file: '/home/jane/Sky/time/2031/W11/03-16/email_Jane_Atlas.md' },
            { file: '/home/jane/Sky/time/2031/W11/03-16/slack_Atlas.md' },
          ],
          editor: 'cursor',
        },
      ],
    ],
  })
})

test('openSavedFiles does nothing when set to none or given no files', async () => {
  let launches = 0
  const none = await openSavedFiles(['time/2031/W11/03-16/a.md'], {
    platform: 'darwin',
    loadConfig: () => baseConfig({ openSavedIn: 'none' }),
    run: async () => {
      launches++
      return { success: true, code: 0, stdout: '', stderr: '' }
    },
    openInEditor: async () => {
      launches++
    },
    openUrl: async () => {
      launches++
    },
  })
  const empty = await openSavedFiles([], {
    platform: 'darwin',
    loadConfig: () => baseConfig({ openSavedIn: 'browser' }),
    run: async () => {
      launches++
      return { success: true, code: 0, stdout: '', stderr: '' }
    },
  })

  assert({
    given: 'openSavedIn set to none, or an empty file list',
    should: 'return zero opened without spawning any process',
    actual: [none, empty, launches],
    expected: [{ target: 'none', opened: 0 }, { target: 'browser', opened: 0 }, 0],
  })
})

test('openSavedFiles rejects paths outside the notebook or with traversal segments before launching', async () => {
  let launches = 0
  const invalid = ['', '../escape.md', 'time/./a.md', '/etc/passwd']
  const rejected = await Promise.all(
    invalid.map((file) =>
      openSavedFiles([file], {
        platform: 'darwin',
        loadConfig: () => baseConfig({ openSavedIn: 'browser' }),
        run: async () => {
          launches++
          return { success: true, code: 0, stdout: '', stderr: '' }
        },
      }).then(
        () => false,
        () => true,
      ),
    ),
  )

  assert({
    given: 'empty, traversing, or out-of-notebook paths',
    should: 'reject every path without launching the OS opener',
    actual: [rejected, launches, toNotebookRelativePath('./time/2031/a.md', '/home/jane/Sky')],
    expected: [[true, true, true, true], 0, 'time/2031/a.md'],
  })
})

test('openSavedFiles reports macOS open failures cleanly', async () => {
  const error = await openSavedFiles(['time/2031/W11/03-16/a.md'], {
    platform: 'darwin',
    loadConfig: () => baseConfig({ openSavedIn: 'browser' }),
    run: async () => ({ success: false, code: 1, stdout: '', stderr: 'browser unavailable' }),
  }).then(
    () => null,
    (err: Error) => err.message,
  )

  assert({
    given: 'a failing macOS open command',
    should: 'throw with the stderr message',
    actual: [error, explorerFileUrl('time/2031/W11/03-16/a.md', 9999)],
    expected: ['browser unavailable', 'http://localhost:9999/explorer/time/2031/W11/03-16/a.md'],
  })
})
