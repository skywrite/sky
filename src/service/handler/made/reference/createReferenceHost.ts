import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, rm, stat, writeFile } from 'node:fs/promises'
import * as os from 'node:os'
import * as path from 'node:path'
import { appOf } from '#lib/made/reference/appOf.ts'
import { cleanSubject, subjectFor, titleOfFile, titleOfMade } from '#lib/made/reference/naming.ts'
import { createPainter, type Painter } from '#lib/made/reference/painter.ts'
import { ReferencePictures } from '#lib/made/reference/pictures.ts'
import { filesOf, isFile, keptPath, pictureSet } from '#lib/made/reference/sources.ts'
import { referenceDir, ReferenceStore } from '#lib/made/reference/store.ts'
import type { ReferenceRecord, ReferenceSource } from '#lib/made/reference/types.ts'
import { linkOf, referenceView, type ReferenceView, sourceOfLink } from '#lib/made/reference/view.ts'
import { madeSlug } from '#lib/made/store.ts'
import { copyFileDedup, safeAttachmentName, sha256File } from '#lib/notebook/attachments.ts'
import { imageCreationStamp } from '#lib/notebook/imageName.ts'
import { runExecutable } from '#lib/sys/mod.ts'
import { readTextFile } from '#shared/fs/mod.ts'
import { isRelativeAttachmentPath } from '#shared/models/Markdown/Document/attachment.ts'
import { Document } from '#shared/models/Markdown/mod.ts'
import { type ChatFileRef, referenceIdOf } from '#universal/ai/chatFiles.ts'
import { epochMillisecondsNow } from '#universal/dates/nbdt/mod.ts'
import { defaultTrashDir, moveFile, trashFile } from '../../attachments/keep.ts'
import { titleOf } from '../../day/record.ts'
import { notebookToday, type MadeThing } from '../createMadeHost.ts'
import type { ReferenceRoutesOptions } from './mod.ts'

export interface ReferenceHostConfig {
  DIR_BASE: string
  DIR_TIME: string
  DIR_STATE: string
  DIR_FILES: string
  DIR_DAY_ATTACHMENTS: string
  DIR_USER_DATA: string
}

export interface ReferenceHostOptions {
  /** The thing in Sky Made with this id: where it lives, or its files on this Mac */
  made: (id: string) => Promise<MadeThing | null>
  painter?: Painter
  /** The notebook's current day, `YYYY-MM-DD` */
  today?: () => Promise<string>
  home?: string
  /** Show a file in the Finder */
  reveal?: (file: string) => Promise<boolean>
  /** Where a removed file goes: the Mac's Trash by default */
  trashDir?: string
  /** Epoch milliseconds, for when a file was kept or used */
  clock?: () => number
  /** `YYYY-MM-DD_HHMMSS`, the first half of a record's name and of a copied file's */
  stamp?: () => string
}

/** What a chat is given of a reference file, to start something new from. */
export interface ReferenceMaterial {
  title: string
  /** The app it lives in, for one kept outside this Mac: "Google Slides" */
  app?: string
  source: { kind: 'url'; url: string } | { kind: 'note'; file: string } | { kind: 'files'; files: string[] }
  /** The address the message keeps for it: its own, or its note's page. Null for files. */
  link: string | null
  /** Its pages as Sky has drawn them, each with the file it shows: a note's own pictures, or a file's pages */
  pictures: { picture: string; of: string }[]
}

export interface ReferenceHost extends ReferenceRoutesOptions {
  /** What a chat gets of the one a message carries, or why it cannot have it */
  material: (clip: ChatFileRef) => Promise<ReferenceMaterial | { refused: string }>
  /** These went out with a message: they come first from now on */
  used: (ids: readonly string[]) => Promise<void>
  /** The files on this Mac that something here points at: another page leaves them where they are */
  files: () => Promise<Set<string>>
}

/** The folder the files a person adds are copied into, inside the media folder's `files/`. */
const ADDED = 'reference-files'
/** How long the last change can be undone from the page. After that, what moved is still in the Trash. */
const UNDO_KEPT_MS = 10 * 60_000

const sameSource = (a: ReferenceSource, b: ReferenceSource): boolean => JSON.stringify(a) === JSON.stringify(b)

/**
 * The page's view of the reference files: Sky's own list of them under state, what each one points at,
 * and pictures of their pages. Only a file added from this computer is copied; everything else stays
 * where it is.
 */
export function createReferenceHost(config: ReferenceHostConfig, options: ReferenceHostOptions): ReferenceHost {
  const places = { notebook: config.DIR_BASE, media: config.DIR_USER_DATA }
  const clock = options.clock ?? epochMillisecondsNow
  const stamp = options.stamp ?? imageCreationStamp
  const store = new ReferenceStore(referenceDir(config.DIR_STATE), stamp, clock)
  const pictures = new ReferencePictures(
    path.join(store.dir, 'pictures'),
    options.painter ?? createPainter(places),
    clock,
  )
  const today = options.today ?? (() => notebookToday(config.DIR_TIME))
  const home = options.home ?? os.homedir()
  const trashDir = options.trashDir ?? defaultTrashDir(config.DIR_USER_DATA)
  const reveal =
    options.reveal ??
    (async (file: string) => process.platform === 'darwin' && (await runExecutable('open', ['-R', file])).success)

  const changes = new Map<string, { undo: () => Promise<boolean>; expires: number }>()
  /** Remember how to take a change back. Answers with the token that does it. */
  const undoable = (undo: () => Promise<boolean>): string => {
    const now = clock()
    for (const [token, change] of changes) if (change.expires < now) changes.delete(token)
    const token = randomUUID()
    changes.set(token, { undo, expires: now + UNDO_KEPT_MS })
    return token
  }

  /** The files on this Mac it points at that are still there, in order. */
  const presentFiles = async (source: ReferenceSource): Promise<string[]> => {
    const files = filesOf(source, places)
    const there = await Promise.all(files.map(isFile))
    return files.filter((_, index) => there[index])
  }

  /** Take one off the page, and the copies Sky made for it to the Trash. Answers with the way back. */
  const take = async (record: ReferenceRecord): Promise<{ back: () => Promise<boolean>; trashed: number }> => {
    const moves: { from: string; to: string }[] = []
    try {
      for (const file of record.copied ? filesOf(record.source, places) : []) {
        if (await isFile(file)) moves.push({ from: file, to: await trashFile(file, trashDir) })
      }
      await store.remove(record.id)
    } catch (error) {
      for (const move of moves.toReversed()) await moveFile(move.to, move.from).catch(() => {})
      throw new Error(`Sky could not remove “${record.title}”: ${(error as Error).message}. Nothing was changed.`, {
        cause: error,
      })
    }
    const back = async () => {
      let whole = true
      for (const move of moves.toReversed()) {
        // Something else in the file's old place is left alone: the file stays in the Trash.
        if ((await isFile(move.to)) && !(await isFile(move.from))) await moveFile(move.to, move.from)
        else whole = false
      }
      return (await store.restore(record.id)) && whole
    }
    return { back, trashed: moves.length }
  }

  /** Put one on the page under the subject its title names, unless it is there already. */
  const add = async (
    given: { title: string; source: ReferenceSource; made?: string; copied?: boolean },
    records: readonly ReferenceRecord[],
  ): Promise<{ record: ReferenceRecord; fresh: boolean }> => {
    const kept = records.find((record) => sameSource(record.source, given.source))
    if (kept) return { record: kept, fresh: false }
    const subject = subjectFor(
      given.title,
      records.map((record) => record.subject),
    )
    return { record: await store.add({ ...given, subject }), fresh: true }
  }

  /** The record whose copied file holds these same bytes, so a file added twice is kept once. */
  const sameFile = async (file: string, records: readonly ReferenceRecord[]): Promise<ReferenceRecord | undefined> => {
    const { size } = await stat(file)
    let hash: string | undefined
    for (const record of records) {
      if (!record.copied) continue
      for (const copy of filesOf(record.source, places)) {
        const there = await stat(copy).catch(() => null)
        if (there?.size !== size) continue
        hash ??= await sha256File(file)
        if ((await sha256File(copy)) === hash) return record
      }
    }
    return undefined
  }

  const sourceOfNote = async (note: string): Promise<{ title: string; source: ReferenceSource } | null> => {
    const file = path.join(config.DIR_BASE, note)
    if (!isRelativeAttachmentPath(note) || path.extname(note).toLowerCase() !== '.md' || !(await isFile(file)))
      return null
    const title = titleOf(Document.fromMarkdown(await readTextFile(file)), note)
    // A note that names itself nowhere is known by its file, read as a person would write it.
    const own = title === path.basename(note, '.md') ? titleOfFile(note) : title
    return { title: own, source: { kind: 'note', path: note } }
  }

  return {
    async list() {
      const records = await store.list()
      await pictures.look(records)
      const files = records.flatMap((record) => filesOf(record.source, places))
      const present = new Set(
        (await Promise.all(files.map(async (file) => ((await isFile(file)) ? file : '')))).filter(Boolean),
      )
      const sets = new Map(await Promise.all(records.map(async ({ id }) => [id, await pictures.of(id)] as const)))
      const facts = {
        places: { ...places, home, attachments: config.DIR_DAY_ATTACHMENTS, today: await today() },
        present: (file: string) => present.has(file),
        pictures: (id: string) => sets.get(id) ?? null,
        drawing: (id: string) => pictures.isDrawing(id),
        failure: (id: string) => pictures.problem(id),
      }
      return records.map((record): ReferenceView => referenceView(record, facts))
    },

    async keep(what) {
      const records = await store.list()
      let given: Parameters<typeof add>[0]
      if ('note' in what) {
        const note = await sourceOfNote(what.note)
        if (!note) return { refused: 'Sky could not find that note, so there is nothing to keep.' }
        given = note
      } else {
        const thing = await options.made(what.made)
        if (!thing) return { refused: 'Sky Made no longer lists that, so there is nothing to keep.' }
        if (thing.kind === 'podcast') return { refused: 'Sky cannot start something new from a podcast.' }
        if (thing.url?.startsWith('/')) return { refused: 'This already lives in Sky.' }
        if (!thing.url && thing.files.length === 0)
          return { refused: `“${thing.title}” has been moved or deleted, so there is nothing to keep.` }
        const source: ReferenceSource = thing.url
          ? { kind: 'url', url: thing.url }
          : { kind: 'files', paths: thing.files.map((file) => keptPath(file, places)) }
        given = { title: titleOfMade(thing.title), source, made: what.made }
      }
      const { record, fresh } = await add(given, records)
      const undo = async () => {
        await take(record)
        return true
      }
      return { id: record.id, undo: fresh ? undoable(undo) : null }
    },

    async addFiles(uploads) {
      const empty = uploads.find((upload) => upload.size === 0)
      if (empty) return { refused: `${empty.name} is empty, so there is nothing to keep.` }
      const dir = path.join(config.DIR_FILES, ADDED)
      const added: ReferenceRecord[] = []
      const already: ReferenceRecord[] = []
      const work = await mkdtemp(path.join(os.tmpdir(), 'sky-reference-upload-'))
      try {
        await mkdir(dir, { recursive: true })
        for (const [index, upload] of uploads.entries()) {
          const name = safeAttachmentName(upload.name)
          const arrived = path.join(work, String(index))
          await writeFile(arrived, new Uint8Array(await upload.arrayBuffer()))
          const records = await store.list()
          const twin = await sameFile(arrived, records)
          if (twin) {
            if (!added.includes(twin)) already.push(twin)
            continue
          }
          const title = titleOfFile(name)
          const wanted = `${stamp()}_${madeSlug(title)}${path.extname(name).toLowerCase()}`
          const copy = await copyFileDedup(arrived, dir, wanted, { unique: true })
          const source: ReferenceSource = { kind: 'files', paths: [keptPath(path.join(dir, copy!), places)] }
          added.push((await add({ title, source, copied: true }, records)).record)
        }
      } finally {
        await rm(work, { recursive: true, force: true })
      }
      const undo = async () => {
        for (const record of added) await take(record)
        return true
      }
      return { added: added.map(named), already: already.map(named), undo: added.length > 0 ? undoable(undo) : null }
    },

    move: (id, subject) => store.update(id, { subject: cleanSubject(subject) }),

    async remove(id) {
      const record = await store.read(id)
      if (!record) return null
      const { back, trashed } = await take(record)
      return { undo: undoable(back), trashed }
    },

    async undo(token) {
      const change = changes.get(token)
      if (!change || change.expires < clock()) return 'nothing'
      changes.delete(token)
      return (await change.undo()) ? 'ok' : 'partly'
    },

    async file(id, index) {
      const record = await store.read(id)
      if (record?.source.kind !== 'files') return null
      // The place among the files that are still there: those are the ones with a picture.
      return (await presentFiles(record.source))[index] ?? null
    },

    async reveal(id) {
      const record = await store.read(id)
      const [file] = record ? await presentFiles(record.source) : []
      return file ? reveal(file) : false
    },

    picture: (id, version, page, size) => pictures.file(id, version, page, size),

    async material({ name, url }) {
      const id = referenceIdOf(url)
      const record = id ? await store.read(id) : (await store.list()).find((each) => linkOf(each.source) === url)
      if (id && !record)
        return { refused: `“${name}” is no longer in Reference Files. Remove it from the message and send again.` }
      // A message sent again carries the address itself, and the file may have left Reference Files since.
      const source = record?.source ?? sourceOfLink(url)
      if (!source) return { refused: `“${name}” is not something Sky can open. Remove it from the message.` }
      const title = record?.title ?? name
      const link = linkOf(source)
      if (source.kind === 'url') return { title, app: appOf(source.url).app, source, link, pictures: [] }
      const files = await presentFiles(source)
      if (files.length === 0)
        return {
          refused: `“${title}” has been moved or deleted, so Sky cannot start from it. Remove it from the message and send again.`,
        }
      const drawn = record ? await pictures.pages(record.id) : []
      if (source.kind === 'note') {
        const set = (await pictureSet(source, places)) ?? []
        const shown = set.length > 0 ? drawn.map((picture, index) => ({ picture, of: set[index] ?? files[0]! })) : []
        return { title, source: { kind: 'note', file: files[0]! }, link, pictures: shown }
      }
      // One file's pages are all of it. Of several files, each has given one page.
      const shown = drawn.map((picture, index) => ({
        picture,
        of: files.length === 1 ? files[0]! : (files[index] ?? ''),
      }))
      return { title, source: { kind: 'files', files }, link, pictures: shown }
    },

    used: (ids) => store.use(ids),

    async files() {
      const records = await store.list()
      return new Set(records.flatMap(({ source }) => (source.kind === 'files' ? filesOf(source, places) : [])))
    },
  }
}

const named = ({ id, title }: ReferenceRecord) => ({ id, title })
