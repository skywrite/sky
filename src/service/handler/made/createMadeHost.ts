import { stat } from 'node:fs/promises'
import * as os from 'node:os'
import * as path from 'node:path'
import { type MadeAttempts, madeAttempts } from '#lib/made/attempts.ts'
import { type DayNote, entriesOfNote } from '#lib/made/dayNotes.ts'
import { firstPagePng } from '#lib/made/firstPage.ts'
import { mergeMade } from '#lib/made/list.ts'
import { aboutOf, attemptView, type MadeReportView, viewOf } from '#lib/made/report.ts'
import { madeDir, MadeStore } from '#lib/made/store.ts'
import type { MadeEntry } from '#lib/made/types.ts'
import { safeAttachmentName } from '#lib/notebook/attachments.ts'
import { runCommand } from '#lib/sys/mod.ts'
import type MarkdownStore from '#shared/models/Markdown/Store/mod.ts'
import { dayAttachmentsDir, fetchNow, isActionPath, parseTimePath } from '#shared/nbfs/mod.ts'
import { PlainDate } from '#universal/dates/nbdt/mod.ts'
import { chatSourceLinks } from '../chat/sourceLinks.ts'
import { madeContentType, type MadeRoutesOptions } from './mod.ts'

export interface MadeHostConfig {
  DIR_BASE: string
  DIR_TIME: string
  DIR_STATE: string
  DIR_STATE_AI_CHATS: string
  DIR_DAY_ATTACHMENTS: string
}

export interface MadeHostOptions {
  attempts?: MadeAttempts
  /** The notebook's current day, `YYYY-MM-DD` */
  today?: () => Promise<string>
  home?: string
  /** Show a file in the Finder */
  reveal?: (file: string) => Promise<boolean>
  /** A picture of a PDF's first page, as a PNG on disk */
  firstPage?: (pdf: string) => Promise<string | null>
}

/** What the notebook itself says, read once per change to it. */
interface NotebookFacts {
  version: number
  /** The made things the day notes tell of */
  entries: MadeEntry[]
  /** The newest saved chat that worked on each outside file, by the file's address */
  chatOfUrl: Map<string, string>
}

const LINKED = /\]\((https?:\/\/[^)\s]+)\)/

function readNotebook(store: MarkdownStore, baseDir: string): NotebookFacts {
  const entries: MadeEntry[] = []
  const chatOfUrl = new Map<string, string>()
  for (const file of store.time.paths) {
    const image = isActionPath('image', file)
    const google = !image && isActionPath('googleDoc', file)
    const chat = !image && !google && isActionPath('chat', file)
    if (!image && !google && !chat) continue
    const doc = store.time.findByPath(file)
    if (!doc) continue
    const rel = path.relative(baseDir, file)
    if (chat) {
      for (const entry of doc.rel) {
        const url = LINKED.exec(entry)?.[1]
        // Paths run year, week, day: the later chat sorts after.
        if (url && rel > (chatOfUrl.get(url) ?? '')) chatOfUrl.set(url, rel)
      }
      continue
    }
    const placed = parseTimePath(file)
    if (placed?.kind !== 'day') continue
    const note: DayNote = {
      kind: image ? 'image' : 'googleDoc',
      rel,
      day: placed.date.ymd,
      created: doc.yaml.created,
      markdown: doc.markdown,
    }
    entries.push(...entriesOfNote(note))
  }
  return { version: store.version, entries, chatOfUrl }
}

const REPORT_KEPT_MS = 1500

/**
 * The page's view of what Sky has made: its own records under state, joined with the notes makers
 * have left in the days, checked against what is still on disk.
 */
export function createMadeHost(
  config: MadeHostConfig,
  notebook: () => MarkdownStore | null,
  options: MadeHostOptions = {},
): MadeRoutesOptions {
  const store = new MadeStore(madeDir(config.DIR_STATE))
  const attempts = options.attempts ?? madeAttempts
  const sourceLinks = chatSourceLinks(path.join(config.DIR_STATE_AI_CHATS, 'source-links'))
  const home = options.home ?? os.homedir()
  const today =
    options.today ??
    (async () => {
      try {
        return (await fetchNow({ timeDir: config.DIR_TIME })).plainDateTime.date
      } catch {
        // A notebook with no started day still has a today.
        return PlainDate.today().ymd
      }
    })
  const reveal =
    options.reveal ??
    (async (file: string) => process.platform === 'darwin' && (await runCommand('open', ['-R', file])).success)

  const firstPage =
    options.firstPage ?? ((pdf: string) => firstPagePng(pdf, path.join(madeDir(config.DIR_STATE), 'previews')))

  let facts: NotebookFacts | null = null
  const notebookFacts = (): NotebookFacts => {
    const current = notebook()
    if (!current) return { version: -1, entries: [], chatOfUrl: new Map() }
    if (facts?.version !== current.version) facts = readNotebook(current, config.DIR_BASE)
    return facts
  }

  /** The merged list, with each thing's files, for the routes that look one thing up. */
  let merged: MadeEntry[] = []
  const entryOf = async (id: string): Promise<MadeEntry | undefined> => {
    const find = () => merged.find((entry) => entry.id === id)
    if (find()) return find()
    await report()
    return find()
  }

  const isFile = async (file: string) => {
    try {
      return (await stat(file)).isFile()
    } catch {
      return false
    }
  }

  // Several rows and tabs ask at once; one reading answers them all.
  let kept: { at: number; report: Promise<MadeReportView> } | null = null
  const report = (): Promise<MadeReportView> => {
    const now = performance.now()
    if (kept && now - kept.at < REPORT_KEPT_MS) return kept.report
    const next = build()
    kept = { at: now, report: next }
    next.catch(() => {
      if (kept?.report === next) kept = null
    })
    return next
  }

  const build = async (): Promise<MadeReportView> => {
    const fromNotebook = notebookFacts()
    const entries = mergeMade(await store.list(), fromNotebook.entries)
    // A picture tidied off the Desktop may still be with its day, where a chat keeps its own copy.
    await Promise.all(
      entries.map(async (entry) => {
        if (entry.kind !== 'image' || !entry.paths) return
        const withDay = path.join(config.DIR_DAY_ATTACHMENTS, dayAttachmentsDir(new PlainDate(entry.created.slice(0, 10))))
        entry.paths = await Promise.all(
          entry.paths.map(async (file) => {
            if (await isFile(file)) return file
            const copy = path.join(withDay, safeAttachmentName(path.basename(file)))
            return (await isFile(copy)) ? copy : file
          }),
        )
      }),
    )
    merged = entries

    const files = [...new Set(entries.flatMap((entry) => entry.paths ?? []))]
    const present = new Set(
      (await Promise.all(files.map(async (file) => ((await isFile(file)) ? file : '')))).filter(Boolean),
    )
    const threads = [...new Set(entries.flatMap((entry) => entry.thread ?? []))]
    const saved = new Map(
      await Promise.all(
        threads.map(async (thread) => [thread, await sourceLinks.get(thread).catch(() => null)] as const),
      ),
    )
    const current = notebook()
    const view = {
      today: await today(),
      home,
      attachmentsRoot: config.DIR_DAY_ATTACHMENTS,
      present: (file: string) => present.has(file),
      showable: (file: string) => madeContentType(file) !== undefined,
      savedChat: (thread: string) => saved.get(thread) ?? null,
      chatOfUrl: (url: string) => fromNotebook.chatOfUrl.get(url) ?? null,
      aboutChat: (chat: string) => {
        const doc = current?.time.findByPath(path.join(config.DIR_BASE, chat))
        return doc ? aboutOf(doc.rel) : []
      },
    }
    return {
      items: entries.map((entry) => viewOf(entry, view)),
      making: attempts.list('making').map(attemptView),
      stopped: attempts.list('stopped').map(attemptView),
    }
  }

  return {
    report,
    async file(id, index) {
      const file = (await entryOf(id))?.paths?.[index]
      return file && madeContentType(file) && (await isFile(file)) ? file : null
    },
    async ofCall(call) {
      const find = () =>
        merged.find((entry) => [entry, ...(entry.history ?? [])].some((made) => made.call === call))?.id
      if (find()) return find()!
      // The thing may have been made since the last reading: read again, afresh.
      kept = null
      await report()
      return find() ?? null
    },
    async preview(id) {
      const pdf = (await entryOf(id))?.paths?.find((file) => path.extname(file).toLowerCase() === '.pdf')
      return pdf && (await isFile(pdf)) ? firstPage(pdf) : null
    },
    async reveal(id) {
      const entry = await entryOf(id)
      for (const file of entry?.paths ?? []) {
        if (await isFile(file)) return reveal(file)
      }
      return false
    },
    dismiss: (id) => attempts.dismiss(id),
  }
}
