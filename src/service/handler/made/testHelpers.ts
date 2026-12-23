import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import * as path from 'node:path'
import { MadeAttempts } from '#lib/made/attempts.ts'
import { madeDir, MadeStore } from '#lib/made/store.ts'
import MarkdownStore from '#shared/models/Markdown/Store/mod.ts'
import { dayActionDir } from '#shared/nbfs/mod.ts'
import type { ChatRoutesOptions } from '../chat/mod.ts'
import { chatSourceLinks } from '../chat/sourceLinks.ts'
import { createTestHttpApp } from '../httpTestHelpers.ts'
import { createMadeHost, type MadeHost, type MadeHostOptions } from './createMadeHost.ts'
import { createReferenceHost } from './reference/createReferenceHost.ts'
import { plainPainter } from './reference/testHelpers.ts'

export const SHEET = 'https://docs.google.com/spreadsheets/d/f1/edit'

/** One transparent pixel: a picture a browser can load. */
const PIXEL_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
)

type WriteNote = (kind: 'image' | 'googleDoc' | 'chat', day: string, name: string, lines: string[]) => Promise<string>

/**
 * A small made-up notebook for Sky Made: an image note, a mission note, the chat that ran the
 * mission, and one record of a PDF a chat made. `more` adds to it before the notebook is read;
 * `host` replaces any of the stand-ins the page's host is given, and `chat` answers messages.
 * "Today" is 2026-12-06.
 */
export async function madeFixture(
  more?: (f: {
    desktop: string
    attachments: string
    notebook: string
    store: MadeStore
    write: WriteNote
  }) => Promise<void>,
  host: MadeHostOptions = {},
  chat?: (notebook: string) => ChatRoutesOptions,
) {
  const root = await mkdtemp(path.join(tmpdir(), 'sky-made-route-'))
  const config = {
    DIR_BASE: path.join(root, 'notebook'),
    DIR_TIME: path.join(root, 'notebook', 'time'),
    DIR_STATE: path.join(root, 'state'),
    DIR_STATE_AI_CHATS: path.join(root, 'state', 'ai', 'chats'),
    DIR_DAY_ATTACHMENTS: path.join(root, 'attachments'),
    DIR_USER_DATA: path.join(root, 'data'),
    DIR_FILES: path.join(root, 'data', 'files'),
  }
  const home = path.join(root, 'home')
  const desktop = path.join(home, 'Desktop')
  await mkdir(desktop, { recursive: true })
  const invite = path.join(desktop, 'beach-house-invitation.png')
  await writeFile(invite, PIXEL_PNG)
  const pdf = path.join(desktop, 'atlas-board-one-pager.pdf')
  await writeFile(pdf, 'pdf bytes')

  const write: WriteNote = async (kind, day, name, lines) => {
    const file = path.join(config.DIR_TIME, dayActionDir(kind, day), name)
    await mkdir(path.dirname(file), { recursive: true })
    await writeFile(file, lines.join('\n'))
    return path.relative(config.DIR_BASE, file)
  }
  await write('image', '2026-12-05', '09-30_image_Beach-house-invitation.md', [
    '---',
    'created: 2026-12-05 09:30',
    'tags: images',
    '---',
    '',
    '# Beach house invitation',
    '',
    '**Prompt:** An invitation for the beach house weekend',
    '',
    `- ${invite}`,
    `- ${path.join(desktop, 'tidied-away.png')}`,
    '',
    '## Report',
    '',
    'Saved 2 images.',
    '',
  ])
  await write('googleDoc', '2026-12-03', '16-20_gsheet_Widget-V2-launch-budget.md', [
    '---',
    'created: 2026-12-03 16:20',
    'tags: google-docs',
    '---',
    '',
    '# Widget-V2 launch budget',
    '',
    "**Mission:** Build a budget sheet from Maria's email",
    '',
    `- created: [Widget-V2 launch budget](${SHEET})`,
    '- read: [Launch notes](https://docs.google.com/document/d/f3/edit)',
    '',
    '## Report',
    '',
    'Built three tabs.',
    '',
  ])
  const budgetChat = await write('chat', '2026-12-03', '16-10_chat_Launch-budget.md', [
    '---',
    'created: 2026-12-03 16:10',
    'rel:',
    `  - "[Widget-V2 launch budget](${SHEET})"`,
    '  - projects/Widget-V2',
    '  - Maria Alvarez',
    '---',
    '',
    '# Launch budget',
    '',
  ])

  const store = new MadeStore(madeDir(config.DIR_STATE), () => '2026-12-06_084233')
  const record = await store.add({
    kind: 'pdf',
    title: 'Atlas board one-pager',
    action: 'created',
    created: '2026-12-06 08:42',
    at: 1,
    ask: 'turn the Q4 numbers into a one-pager for the board',
    thread: 'thread-1',
    call: 'call-1',
    paths: [pdf],
    tool: 'markdown_pdf',
  })
  await chatSourceLinks(path.join(config.DIR_STATE_AI_CHATS, 'source-links')).set(
    'thread-1',
    'time/2026/W49/12-06/actions/ai-chats/08-40_chat_Board-one-pager.md',
  )

  // The chat that made the PDF was saved, and its file is still in the notebook.
  const filedChat = path.join(config.DIR_BASE, 'time/2026/W49/12-06/actions/ai-chats/08-40_chat_Board-one-pager.md')
  await mkdir(path.dirname(filedChat), { recursive: true })
  await writeFile(filedChat, '---\ncreated: 2026-12-06 08:40\n---\n\n# Board one-pager\n')

  await more?.({ desktop, attachments: config.DIR_DAY_ATTACHMENTS, notebook: config.DIR_BASE, store, write })

  const notebook = await MarkdownStore.build({ peopleDirs: [], orgDirs: [], timeDirs: [config.DIR_TIME] })
  const attempts = new MadeAttempts()
  const revealed: string[] = []
  const pictured: string[] = []
  const mac = {
    today: async () => '2026-12-06',
    home,
    trashDir: path.join(root, 'trash'),
    reveal: async (file: string) => {
      revealed.push(file)
      return true
    },
  }
  const made: MadeHost = createMadeHost(config, () => notebook, {
    ...mac,
    attempts,
    keptForReuse: () => referenceFiles.files(),
    // Stands in for the Mac drawing a PDF's first page: a picture a browser can load, and a record of the ask.
    firstPage: async (file) => {
      pictured.push(file)
      return invite
    },
    ...host,
  })
  const referenceFiles = createReferenceHost(config, {
    ...mac,
    made: (id) => made.thing(id),
    painter: plainPainter({ notebook: config.DIR_BASE, media: config.DIR_USER_DATA }),
  })
  const app = createTestHttpApp([config.DIR_TIME], { made, referenceFiles, chat: chat?.(config.DIR_BASE) })
  const get = (route: string) => app.request(`http://localhost/made/_api${route}`)
  const post = (route: string, headers: Record<string, string> = {}) =>
    app.request(`http://localhost/made/_api${route}`, { method: 'POST', headers })
  return {
    app,
    get,
    post,
    attempts,
    revealed,
    pictured,
    record,
    chat: budgetChat,
    referenceFiles,
    pdf,
    invite,
    desktop,
    trash: path.join(root, 'trash'),
    filedChat,
    dispose: () => rm(root, { recursive: true, force: true }),
  }
}
