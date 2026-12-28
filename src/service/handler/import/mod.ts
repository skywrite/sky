/**
 * Meeting from a file — the service's side of dropping a transcript, a
 * recording, a screenshot or a dragged text on the day.
 *
 * A drop becomes a job: the upload staged under the user-data directory,
 * read back at once (length, speakers, turns; for a recording the first
 * minute heard; for a screenshot its pixels), then, on Start, the matching
 * command run in-process the way the terminal runs it. The command's output
 * is the job's progress and its questions park on the job until the browser
 * answers; everything the job says travels as server-sent events, replayed
 * from the start on every connection so a page reopened mid-way shows all
 * of it.
 */

import { createHash, randomUUID } from 'node:crypto'
import { mkdir, rm, utimes, writeFile } from 'node:fs/promises'
import * as path from 'node:path'
import { Hono } from 'hono'
import { streamSSE } from 'hono/streaming'
import type { AudioConversation } from '#commands/all/message/_lib/savedAudioConversation.ts'
import type { MomentMediaDeps } from '#commands/all/moment/lib/fromMedia.ts'
import { documentWorkWhen, isAttachmentNote } from '#commands/all/notes/lib/documentInput.ts'
import { videoSource } from '#commands/all/video/lib/source.ts'
import type { RunEvent } from '#commands/lib/core/runCommand.ts'
import { sha256File } from '#lib/notebook/attachments.ts'
import TagSet from '#shared/models/TagSet/mod.ts'
import { videoTranscriptPair } from '#shared/models/Video/importFiles.ts'
import { Instant, instantNow, PlainDate, PlainDateTime } from '#universal/dates/nbdt/mod.ts'
import { hold } from '../../activity.ts'
import { sourceFileName } from '../attachments/keep.ts'
import { safeAttachmentName } from '../attachments/mod.ts'
import { linkValues } from '../links/mod.ts'
import type { ImportLinksHost } from '../links/types.ts'
import { askMeetingCategory } from './categoryThreshold.ts'
import { canTrashSourceFile, copiesToDayAttachments } from './copiesAttachment.ts'
import {
  type CalendarMatch,
  type CategoryGuess,
  type ImportJob,
  isSettled,
  type JobRecord,
  JobStore,
  type Listen,
  type MeetingSlot,
  progressLine,
  type PromptOnWire,
  type Resume,
  type StagedFile,
  type StartFields,
  summarize,
} from './jobs.ts'
import {
  IMAGE_KINDS,
  type ImportSource,
  isMediaMoment,
  KINDS,
  PHOTO_KINDS,
  type ReadBack,
  readSelection,
} from './readback.ts'
import type {
  FailedSourceTrash,
  ImportSourceFilesHost,
  LocatedSourceFile,
  LocateSourceResult,
  SourceTrashState,
  TrashedSourceFile,
} from './sourceFiles.ts'

export type {
  CalendarMatch,
  CategoryGuess,
  ImportEvent,
  ImportJob,
  ImportState,
  Listen,
  PromptOnWire,
  Resume,
  Stage,
  StagedFile,
  StartFields,
  Tick,
} from './jobs.ts'
export type { ImportKind, ImportSource, ReadBack } from './readback.ts'
export type { ImportSourceFilesHost, LocatedSourceFile, SourceTrashState } from './sourceFiles.ts'
export type { RunEvent } from '#commands/lib/core/runCommand.ts'

export type RunOutcome =
  | { ok: true; file: string | null; files?: string[]; title?: string }
  | { ok: false; message: string; file?: string | null; files?: string[] }

export interface ImportRoutesOptions {
  /** Open the stored journal results as separate browser tabs through the OS. */
  openJournals?: (files: string[]) => Promise<void>
  undoAudio?: (job: ImportJob) => Promise<void>
  audioConversations?: {
    list: (day: string) => Promise<AudioConversation[]>
    get: (file: string) => Promise<AudioConversation>
  }
  links?: ImportLinksHost
  /** Locating, verifying, trashing, and restoring source files copied into attachments. */
  sourceFiles?: ImportSourceFilesHost
  /** Saved user preference for moving imported originals to Trash (undefined = not confirmed yet). */
  trashOriginals?: {
    read: () => boolean | undefined
    write: (enabled: boolean) => void | Promise<void>
  }
  /** The clock the sweep of finished imports reads — a test seam; the wall clock otherwise */
  now?: () => number
  /** Where uploads and their job files live */
  dir: string
  /** What a staged file is, read locally before anything runs */
  read: (file: { path: string; name: string; size: number }) => Promise<ReadBack>
  /** The when sky proposes for a file, notebook time, YYYY-MM-DD HH:MM */
  suggestWhen: (file: StagedFile, readback: ReadBack) => string
  /** The current notebook time for document and image-note capture. */
  captureWhen?: () => string
  /** The first minute of a recording, heard; absent or null when it cannot be */
  listen?: (filePath: string, jobDir: string, meeting: boolean) => Promise<Listen | null>
  /** Decision-model category judgment for text-bearing imports (transcripts, .srt, .txt, dragged text). */
  categorize?: (input: {
    opening: string
    fileName?: string
    source: ImportSource
  }) => Promise<CategoryGuess | undefined>
  /** The opening words of one CAF clip, so the person can tell the clips apart before naming who speaks */
  opening?: (filePath: string, jobDir: string) => Promise<string | null>
  /** A calendar event near the suggested when; absent or null when there is none */
  calendar?: (when: string, readback: ReadBack, slot?: MeetingSlot) => Promise<CalendarMatch | null>
  /**
   * The pipeline's run record for the file: its key, from the file's bytes
   * unless one is already known, and what an earlier run left to pick up.
   * Absent when the host keeps no records.
   */
  record?: (file: {
    path: string
    paths?: string[]
    key: string | null
  }) => Promise<{ key: string; resume: Resume | null }>
  /**
   * Run the import as the person asked: the door command with the job's
   * fields, as one stream of what it reports and asks, ending in how it went.
   * The signal is the person's cancel.
   */
  run: (
    job: ImportJob,
    filePaths: string[],
    signal: AbortSignal,
    mediaDeps?: MomentMediaDeps,
  ) => AsyncGenerator<RunEvent, RunOutcome, void>
  /** Optional photo/GPS hooks supplied by the HTTP host for media-moment runs. */
  momentMedia?: MomentMediaDeps
  /** The journal types the dialog offers */
  journalTypes: string[]
}

/** "Voice memo 9:14", "Image 7:44", "Text 16:02", or the file's name without its extension. */
function titleOf(file: StagedFile, readback: ReadBack, when: string): string {
  const time = when.slice(11).replace(/^0/, '')
  if (readback.source === 'audio') return `Voice memo ${time}`
  if (readback.source === 'imessage-audio') return `iMessage Audio ${time}`
  if (readback.source === 'image') return `Image ${time}`
  if (readback.source === 'selection') return `Text ${time}`
  return file.name.replace(/\.[^.]+$/, '')
}

/** What a dragged text is staged as: a file like any other, for the door to read. */
const SELECTION_FILE = 'selection.txt'

/** What a parked question is about, for the row. */
function promptTitle(prompt: PromptOnWire): string {
  if (prompt.kind === 'meeting-review') return 'Check the write-up'
  if (prompt.kind === 'form') return prompt.prompt.title
  return prompt.prompt.message.replace(/\s*\(.*\)\s*$/, '')
}

/** One event of the run, onto the job and out to the page. */
function relay(store: JobStore, record: JobRecord, event: RunEvent): void {
  const { job } = record
  switch (event.type) {
    case 'plan':
      // The root command's plan is the ladder; a child's plan stays its own.
      if (job.plan === null || event.depth <= 1) job.plan = event.steps
      store.emit(record, { type: 'plan', steps: event.steps })
      return
    case 'stage':
      job.stage = { id: event.id, label: event.label, detail: event.detail }
      job.tick = null
      job.line = progressLine(job.stage, null)
      store.emit(record, { type: 'stage', stage: job.stage })
      return
    case 'tick':
      job.tick = { done: event.done, total: event.total, unit: event.unit }
      job.line = progressLine(job.stage, job.tick)
      store.emit(record, { type: 'tick', tick: job.tick })
      return
    case 'line':
      store.emit(record, { type: 'line', text: event.text, level: event.level })
      return
    case 'text':
      store.emit(record, { type: 'text', text: event.text })
      return
    case 'prompt': {
      const prompt: PromptOnWire = { id: event.id, ...event.request }
      record.reply = event.reply
      job.line = `Needs You · ${promptTitle(prompt)}`
      store.emit(record, { type: 'prompt', prompt })
      void store.setState(record, 'needs-you')
      return
    }
    default:
      // Command boundaries are the log's business, not the page's.
      return
  }
}

const WHEN = /^\d{4}-\d{2}-\d{2} \d{1,2}:\d{2}$/

function parseStart(body: unknown, job: ImportJob): StartFields | string {
  const { readback } = job
  const b = (body ?? {}) as Record<string, unknown>
  if (
    b.appendTo !== undefined &&
    (readback.source !== 'imessage-audio' ||
      typeof b.appendTo !== 'string' ||
      !b.appendTo.trim() ||
      b.appendTo.length > 2048)
  )
    return 'Choose a saved iMessage Audio conversation.'
  const appendTo = typeof b.appendTo === 'string' ? b.appendTo : undefined
  const kind = typeof b.kind === 'string' ? b.kind : ''
  if (b.acceptAllReviews !== undefined && typeof b.acceptAllReviews !== 'boolean')
    return 'acceptAllReviews must be true or false.'
  if (b.trashSource !== undefined && typeof b.trashSource !== 'boolean') return 'trashSource must be true or false.'
  let videoUrl: string | undefined
  if (kind === 'video') {
    const sourceUrl = b.videoUrl === undefined ? job.fields?.videoUrl : b.videoUrl
    if (sourceUrl !== undefined && typeof sourceUrl !== 'string') return 'Enter the source video URL as text.'
    if (typeof sourceUrl === 'string' && sourceUrl.trim()) {
      try {
        videoUrl = videoSource(sourceUrl.trim()).url
      } catch (error) {
        return (error as Error).message
      }
    }
    if (!videoUrl) {
      const pair = videoTranscriptPair(job.files ?? [job.file])
      const loomId = pair?.map((file) => file.name.match(/-([a-f\d]{32})\.[^.]+$/i)?.[1]).find(Boolean)
      if (loomId) videoUrl = videoSource(`https://www.loom.com/share/${loomId}`).url
    }
    if (b.recordedAt !== undefined) {
      try {
        Instant.from(String(b.recordedAt))
      } catch {
        return 'Enter a recording timestamp with a timezone.'
      }
    }
  }
  if (!KINDS.includes(kind as StartFields['kind'])) return `kind must be one of ${KINDS.join(', ')}`
  if (!readback.kinds.includes(kind as StartFields['kind'])) return `this file cannot be filed as a ${kind}`
  let when = typeof b.when === 'string' ? b.when.trim() : ''
  const mediaMoment = isMediaMoment(readback.source, kind)
  if (isAttachmentNote(readback.source, kind)) {
    try {
      when = documentWorkWhen(when).toString()
    } catch (error) {
      return (error as Error).message
    }
    if (typeof b.summary !== 'string' || !b.summary.trim() || /[\r\n]/.test(b.summary))
      return 'Enter a title in one line.'
    if (b.tags !== undefined && typeof b.tags !== 'string') return 'Enter tags separated by semicolons.'
  } else if (mediaMoment) {
    if (!WHEN.test(when)) return 'when must be YYYY-MM-DD HH:MM'
    if (b.summary !== undefined && (typeof b.summary !== 'string' || /[\r\n]/.test(b.summary)))
      return 'Enter a title in one line.'
    if (b.tags !== undefined && typeof b.tags !== 'string') return 'Enter tags separated by semicolons.'
  } else if (!WHEN.test(when)) return 'when must be YYYY-MM-DD HH:MM'
  const category =
    b.category === 'Personal'
      ? 'Personal'
      : b.category === 'Professional'
        ? 'Professional'
        : kind === 'moment'
          ? 'Personal'
          : 'Professional'
  const journalType = typeof b.journalType === 'string' && b.journalType.trim() ? b.journalType.trim() : null
  let audioSpeakers: Record<string, string> | undefined
  let to: string | undefined
  if (readback.source === 'imessage-audio') {
    const names = b.audioSpeakers as Record<string, unknown> | null | undefined
    const files = job.files ?? [job.file]
    if (
      !names ||
      typeof names !== 'object' ||
      Array.isArray(names) ||
      Object.keys(names).length !== files.length ||
      files.some(
        ({ name }) =>
          typeof names[name] !== 'string' ||
          !names[name].trim() ||
          names[name].length > 200 ||
          /[\r\n]/.test(names[name]),
      )
    )
      return "Enter who's speaking in each audio file."
    audioSpeakers = Object.fromEntries(files.map(({ name }) => [name, (names[name] as string).trim()]))
    // One clip is a message to someone; a conversation's other speakers say it themselves.
    if (files.length === 1 && !appendTo) {
      const value = typeof b.to === 'string' ? b.to.trim() : ''
      if (!value || value.length > 200 || /[\r\n]/.test(value)) return 'Enter who the message is to.'
      to = value
    }
  }
  let calendarDurationMinutes: number | undefined
  if (b.calendarDurationMinutes !== undefined) {
    if (
      typeof b.calendarDurationMinutes !== 'number' ||
      !Number.isInteger(b.calendarDurationMinutes) ||
      b.calendarDurationMinutes < 1 ||
      b.calendarDurationMinutes >= 24 * 60
    ) {
      return 'calendarDurationMinutes must be a positive number of minutes.'
    }
    if (kind === 'meeting') calendarDurationMinutes = b.calendarDurationMinutes
  }
  const canTrashSource = canTrashSourceFile(readback.source, kind as StartFields['kind'])
  let trashSource: boolean | undefined
  let trashSourcePaths: Record<string, string> | undefined
  if (canTrashSource && typeof b.trashSource === 'boolean') {
    trashSource = b.trashSource
    if (trashSource) {
      const files = job.files ?? [job.file]
      const rawPaths = b.trashSourcePaths
      if (rawPaths !== undefined) {
        if (!rawPaths || typeof rawPaths !== 'object' || Array.isArray(rawPaths)) {
          return 'Choose which original copy to move to Trash.'
        }
        const validated: Record<string, string> = {}
        for (const [fileName, chosen] of Object.entries(rawPaths as Record<string, unknown>)) {
          if (typeof chosen !== 'string' || !chosen) return 'Choose which original copy to move to Trash.'
          const staged = files.find((item) => item.name === fileName)
          if (!staged) return 'Choose which original copy to move to Trash.'
          const allowed = [staged.source?.path, ...(staged.ambiguousSources?.map((s) => s.path) ?? [])].filter(
            (p): p is string => Boolean(p),
          )
          if (!allowed.includes(chosen)) return 'Choose a located copy to move to Trash.'
          validated[fileName] = chosen
        }
        if (Object.keys(validated).length > 0) trashSourcePaths = validated
      }
      for (const staged of files) {
        if (!staged.source && staged.ambiguousSources?.length && !trashSourcePaths?.[staged.name]) {
          return 'Choose which original copy to move to Trash.'
        }
      }
    }
  }
  return {
    kind: kind as StartFields['kind'],
    when,
    ...(b.whenStated === true ? { whenStated: true } : {}),
    ...(b.dayStated === true ? { dayStated: true } : {}),
    ...(calendarDurationMinutes !== undefined ? { calendarDurationMinutes } : {}),
    category,
    ...(typeof b.categoryStated === 'boolean' ? { categoryStated: b.categoryStated } : {}),
    journalType,
    fresh: b.fresh === true,
    ...(trashSource !== undefined ? { trashSource } : {}),
    ...(trashSourcePaths ? { trashSourcePaths } : {}),
    ...(kind === 'video'
      ? {
          ...(videoUrl ? { videoUrl } : {}),
          recordedAt: typeof b.recordedAt === 'string' ? b.recordedAt : readback.recordedAt,
          ...(b.acceptAllReviews === true ? { acceptAllReviews: true } : {}),
        }
      : {}),
    ...(audioSpeakers ? { audioSpeakers } : {}),
    ...(to ? { to } : {}),
    ...(appendTo ? { appendTo } : {}),
    ...(isAttachmentNote(readback.source, kind)
      ? {
          summary: (b.summary as string).trim(),
          body: typeof b.body === 'string' ? b.body : '',
          ...(typeof b.tags === 'string' && b.tags.trim() ? { tags: TagSet.fromString(b.tags).toString() } : {}),
        }
      : mediaMoment
        ? {
            ...(typeof b.summary === 'string' && b.summary.trim() ? { summary: b.summary.trim() } : {}),
            ...(typeof b.body === 'string' && b.body.trim() ? { body: b.body } : {}),
            ...(typeof b.tags === 'string' && b.tags.trim() ? { tags: TagSet.fromString(b.tags).toString() } : {}),
          }
        : {}),
  }
}

export function createImportRoutes(options: ImportRoutesOptions): Hono {
  const store = new JobStore(options.dir)
  const loaded = store.load()
  const app = new Hono()
  const linkWrites = new Map<string, Promise<void>>()
  const openingJournals = new Map<string, Promise<void>>()
  const restoringSources = new Set<string>()
  /** What the dialog needs besides the job. An unsaved Trash choice is one the person has not been asked for yet. */
  const dialogOptions = () => {
    const saved = options.trashOriginals?.read()
    return {
      journalTypes: options.journalTypes,
      trashOriginals: { configured: saved !== undefined, enabled: saved ?? true },
    }
  }
  // A selection arriving as the command finishes must land before or after filing, never between reads.
  const withLinks = (id: string, action: () => Promise<void>): Promise<void> => {
    const work = (linkWrites.get(id) ?? Promise.resolve()).catch(() => {}).then(action)
    linkWrites.set(id, work)
    void work
      .finally(() => {
        if (linkWrites.get(id) === work) linkWrites.delete(id)
      })
      .catch(() => {})
    return work
  }
  const saveLinks = async (record: JobRecord) => {
    const { job } = record
    const desired = job.links ?? []
    const linked = job.linked ?? []
    if (!job.result) return
    try {
      if (desired.length > 0 || linked.length > 0) {
        if (!options.links) throw new Error('Link saving is not available.')
        for (const file of job.result.files ?? [job.result.file]) {
          await options.links.update(
            file,
            desired,
            linked.filter((v) => !desired.includes(v)),
          )
        }
      }
      job.linked = [...desired]
      job.linkError = null
    } catch (error) {
      // The record was filed. A failed metadata save must not rerun the import and create a duplicate.
      job.linkError = `The record was saved, but its links could not be saved. ${(error as Error).message}`
    }
    store.emit(record, { type: 'links', links: desired, error: job.linkError ?? null })
  }

  const trashImportedSources = async (record: JobRecord, succeeded: boolean) => {
    const { job } = record
    const host = options.sourceFiles
    const fields = job.fields
    if (!host || !fields?.trashSource || !job.result) return
    if (!canTrashSourceFile(job.readback.source, fields.kind)) return
    const copiesAttachment = copiesToDayAttachments(job.readback.source, fields.kind)
    // Non-copied audio imports keep no copy in attachments, so never trash unless the import succeeded.
    if (!copiesAttachment && !succeeded) return
    if (job.sourceTrash?.trashed.length) return

    const stagedFiles = job.files ?? [job.file]
    const targets: Array<{ file: StagedFile; displayName: string; source: LocatedSourceFile; sha256: string }> = []
    const seenPaths = new Set<string>()
    for (const staged of stagedFiles) {
      if (!staged.sha256) continue
      const chosen =
        staged.source ??
        staged.ambiguousSources?.find((candidate) => candidate.path === fields.trashSourcePaths?.[staged.name])
      if (!chosen) continue
      const resolved = path.resolve(chosen.path)
      if (seenPaths.has(resolved)) continue
      seenPaths.add(resolved)
      targets.push({
        file: staged,
        displayName: staged.originalName ?? path.basename(chosen.path),
        source: chosen,
        sha256: staged.sha256,
      })
    }
    if (targets.length === 0) return

    const filedDocs = job.result.files?.length ? job.result.files : [job.result.file]
    const trashed: TrashedSourceFile[] = []
    const failed: FailedSourceTrash[] = []
    try {
      let verifiedHashes: Set<string> | null = null
      if (copiesAttachment) {
        verifiedHashes = await host.verifyCopiedAttachments(
          filedDocs,
          targets.map((target) => target.sha256),
        )
      } else if (!(await host.verifyFiledDocuments(filedDocs))) {
        for (const target of targets) {
          failed.push({
            name: target.displayName,
            where: target.source.where,
            reason: 'the saved document could not be verified on disk',
          })
        }
      }
      if (failed.length === 0) {
        for (const target of targets) {
          if (verifiedHashes && !verifiedHashes.has(target.sha256)) {
            if (succeeded) {
              failed.push({
                name: target.displayName,
                where: target.source.where,
                reason: 'no matching copy was found in the day’s attachments',
              })
            }
            continue
          }
          const result = await host.trash({
            sourcePath: target.source.path,
            name: target.displayName,
            size: target.file.size,
            lastModified: target.file.lastModified,
            sha256: target.sha256,
          })
          if (result.ok) {
            trashed.push({
              name: target.displayName,
              where: target.source.where,
              from: target.source.path,
              to: result.to,
            })
          } else {
            failed.push({ name: target.displayName, where: target.source.where, reason: result.reason })
          }
        }
      }
    } catch (error) {
      if (succeeded || trashed.length > 0) {
        failed.push({
          name: targets[0].displayName,
          where: targets[0].source.where,
          reason: error instanceof Error ? error.message : String(error),
        })
      }
    }
    if (trashed.length > 0 || failed.length > 0) {
      job.sourceTrash = { trashed, failed }
    }
  }

  const notFound = (c: { json: (body: unknown, status: 404) => Response }) => c.json({ message: 'no such import' }, 404)

  const settleCategory = async (record: JobRecord, suggestion: CategoryGuess | null | undefined) => {
    if (store.get(record.job.id) !== record) return
    record.job.categoryPending = false
    record.job.categorySuggestion = suggestion
    store.emit(record, { type: 'category', suggestion: suggestion ?? null })
    await store.persist(record.job)
  }
  const categorizePreview = (record: JobRecord, opening: string) => {
    const { file, readback } = record.job
    const fileName = readback.source === 'selection' ? undefined : (file.originalName ?? file.name)
    if (!options.categorize) return
    record.job.categoryPending = true
    record.categorized = options
      .categorize({ opening, fileName, source: readback.source })
      .catch(() => undefined)
      .then((suggestion) => settleCategory(record, suggestion ?? null))
      .catch(() => {})
  }

  // Switching away from Meeting and pressing Import can race. Both requests share the same preview,
  // including when the first words of a recording have not arrived yet.
  const ensurePreview = async (record: JobRecord) => {
    await record.categorized
    const { job } = record
    const opening = job.readback.opening ?? job.listen?.opening
    if (store.get(job.id) !== record || !opening || job.categorySuggestion !== undefined) return
    if (!job.categoryPending) categorizePreview(record, opening)
    await record.categorized
  }

  // A file arrives: staged, read back, and — for a recording — listened to.
  // Text dragged onto the day arrives as a `text` field instead, and is
  // staged as a file of its own.
  app.post('/', async (c) => {
    await loaded
    const body = await c.req.raw.formData().catch(() => null)
    const filingDay = body?.get('day')
    if (filingDay !== null && filingDay !== undefined) {
      try {
        if (
          typeof filingDay !== 'string' ||
          !/^\d{4}-\d{2}-\d{2}$/.test(filingDay) ||
          new PlainDate(filingDay).toString() !== filingDay
        )
          throw new Error('Invalid day')
      } catch {
        return c.json({ message: 'Choose a valid day.' }, 400)
      }
    }
    const existingAttachment = body?.get('existing') === '1'
    const meeting = body?.get('meeting') === '1'
    const meetingWhen = body?.get('meetingWhen')
    const meetingTitle = body?.get('meetingTitle')
    const meetingKey = body?.get('meetingKey')
    const meetingSlot: MeetingSlot | undefined =
      meeting && typeof meetingWhen === 'string' && WHEN.test(meetingWhen) && typeof meetingTitle === 'string'
        ? {
            when: meetingWhen,
            title: meetingTitle.slice(0, 512),
            ...(typeof meetingKey === 'string' && /^[a-f0-9]{64}$/.test(meetingKey) ? { key: meetingKey } : {}),
          }
        : undefined
    const uploads = body?.getAll('file') ?? []
    if (!uploads.every((upload): upload is File => upload instanceof File)) {
      return c.json({ message: 'a file is required' }, 400)
    }
    const field = uploads.length === 0 ? body?.get('text') : null
    // Multipart sends every line break in a field as CRLF; the text had its own.
    const selection = typeof field === 'string' ? field.replace(/\r\n?/g, '\n') : null
    if (uploads.length === 0 && selection === null) return c.json({ message: 'a file is required' }, 400)
    if (selection !== null && !selection.trim()) return c.json({ message: 'the text is empty' }, 400)
    const empty = uploads.find((upload) => upload.size === 0)
    if (empty) return c.json({ message: uploads.length > 1 ? `${empty.name} is empty` : 'the file is empty' }, 400)
    const id = randomUUID()
    const dir = store.jobDir(id)
    await mkdir(dir, { recursive: true })
    const files: StagedFile[] = []
    const readbacks: ReadBack[] = []
    const modified = body?.getAll('lastModified') ?? []
    const names = new Set(['job.json'])
    try {
      if (selection !== null) {
        // No file clock: the proposal is the moment it was dropped.
        const bytes = new TextEncoder().encode(selection)
        await writeFile(path.join(dir, SELECTION_FILE), bytes, { flag: 'wx' })
        files.push({ name: SELECTION_FILE, size: bytes.byteLength, lastModified: null })
        readbacks.push(readSelection(selection))
      }
      for (const [index, upload] of uploads.entries()) {
        // The image command accepts comma-separated paths. Keep staged names
        // unambiguous, and never overwrite a same-named screenshot in the group.
        const base = safeAttachmentName(upload.name).replaceAll(',', '-')
        const ext = path.extname(base)
        let name = base
        let suffix = 2
        while (names.has(name.toLowerCase())) name = `${base.slice(0, base.length - ext.length)}-${suffix++}${ext}`
        names.add(name.toLowerCase())
        const filePath = path.join(dir, name)
        await writeFile(filePath, upload.stream(), { flag: 'wx' })
        const raw = typeof modified[index] === 'string' ? Number(modified[index]) : Number.NaN
        const lastModified = Number.isFinite(raw) && raw > 0 ? raw : null
        // message:new orders screenshots by their capture times, not upload times.
        if (lastModified !== null) await utimes(filePath, lastModified / 1000, lastModified / 1000)
        const originalName = sourceFileName(upload.name)
        files.push({
          name,
          size: upload.size,
          lastModified,
          ...(originalName && originalName !== name ? { originalName } : {}),
        })
        readbacks.push(await options.read({ path: filePath, name, size: upload.size }))
      }
    } catch (error) {
      await rm(dir, { recursive: true, force: true })
      throw error
    }
    const audioConversation = readbacks.every((readback) => readback.source === 'imessage-audio')
    const videoPair = videoTranscriptPair(files)
    if (videoPair) {
      const indices = videoPair.map((file) => files.indexOf(file))
      const orderedReadbacks = indices.map((index) => readbacks[index])
      files.splice(0, files.length, ...videoPair)
      readbacks.splice(0, readbacks.length, ...orderedReadbacks)
    }
    const allImages = files.length > 1 && readbacks.every((readback) => readback.source === 'image')
    const mixedVisualMedia =
      files.length > 1 &&
      !audioConversation &&
      !videoPair &&
      !allImages &&
      readbacks.every((readback) => readback.source === 'image' || readback.source === 'video')
    if (files.length > 1 && !audioConversation && !videoPair && !allImages && !mixedVisualMedia) {
      await rm(dir, { recursive: true, force: true })
      return c.json(
        {
          message:
            'Group photos and video clips, CAF audio turns, or one video with its matching transcript. Other files need separate imports.',
        },
        400,
      )
    }
    const file = files[0]
    const filePath = path.join(dir, file.name)
    const refused = readbacks.findIndex(
      (readback, index) =>
        readback.refusal !== null &&
        !(videoPair && index === 1 && /no audio track/i.test(readback.refusal)) &&
        !(mixedVisualMedia && readback.source === 'video' && /no audio track/i.test(readback.refusal)),
    )
    const mixedSummary = () => {
      const photos = readbacks.filter((r) => r.source === 'image').length
      const videos = readbacks.filter((r) => r.source === 'video').length
      const parts: string[] = []
      if (photos > 0) parts.push(`${photos} photo${photos === 1 ? '' : 's'}`)
      if (videos > 0) parts.push(`${videos} video${videos === 1 ? '' : 's'}`)
      return parts.join(', ')
    }
    const readback: ReadBack =
      files.length === 1
        ? readbacks[0]
        : videoPair
          ? {
              ...readbacks[0],
              summary: 'Video with transcript',
              kinds: refused < 0 ? ['video'] : [],
              refusal: refused < 0 ? null : `${files[refused].name}: ${readbacks[refused].refusal}`,
            }
          : mixedVisualMedia
            ? {
                ...readbacks[0],
                source: 'media',
                summary: mixedSummary(),
                durationMinutes: null,
                kinds: refused < 0 ? ['moment'] : [],
                refusal: refused < 0 ? null : `${files[refused].name}: ${readbacks[refused].refusal}`,
              }
            : (() => {
                const photoBatch = !audioConversation && readbacks.every((item) => item.kinds[0] === 'moment')
                const momentOnly =
                  !audioConversation && readbacks.some((item) => item.kinds.length === 1 && item.kinds[0] === 'moment')
                return {
                  ...readbacks[0],
                  summary: audioConversation
                    ? `${files.length} audio turns → 1 message`
                    : photoBatch
                      ? `${files.length} photos`
                      : `${files.length} images`,
                  durationMinutes: audioConversation
                    ? readbacks.every((item) => item.durationMinutes !== null)
                      ? readbacks.reduce((total, item) => total + item.durationMinutes!, 0)
                      : null
                    : readbacks[0].durationMinutes,
                  kinds:
                    refused < 0
                      ? audioConversation
                        ? ['message']
                        : momentOnly
                          ? ['moment']
                          : photoBatch
                            ? [...PHOTO_KINDS]
                            : [...IMAGE_KINDS]
                      : [],
                  refusal: refused < 0 ? null : `${files[refused].name}: ${readbacks[refused].refusal}`,
                }
              })()
    const captureWhen =
      readback.source === 'document' || readback.source === 'image' || readback.source === 'media'
        ? (options.captureWhen?.() ?? new PlainDateTime().toString())
        : undefined
    const proposed = readback.source === 'document' ? captureWhen! : options.suggestWhen(file, readback)
    const suggestedWhen =
      typeof filingDay === 'string'
        ? readback.source === 'document' ||
          readback.source === 'media' ||
          readback.kinds[0] === 'moment' ||
          audioConversation
          ? `${filingDay} ${proposed.slice(11)}`
          : proposed
        : proposed
    const visualMultiBatch =
      !readback.refusal && files.length > 1 && (readback.source === 'media' || readback.source === 'image')
    // Keyed once, now: a filed run moves the upload on, and the key must outlive it.
    let kept =
      readback.refusal ||
      readback.source === 'document' ||
      (files.length > 1 && !audioConversation && !videoPair) ||
      !options.record
        ? null
        : await options
            .record({
              path: filePath,
              key: null,
              ...(audioConversation ? { paths: files.map((item) => path.join(dir, item.name)) } : {}),
            })
            .catch(() => null)
    if (!kept && visualMultiBatch) {
      const hashes = await Promise.all(files.map((item) => sha256File(path.join(dir, item.name)).catch(() => null)))
      if (hashes.every((h): h is string => Boolean(h))) {
        const key = createHash('sha256')
          .update([...hashes].sort().join('\n'))
          .digest('hex')
          .slice(0, 32)
        kept = { key, resume: null }
      }
    }
    // One run per file: a second would share the first one's run record, and both would file it. The file
    // dropped again while its import runs or waits opens that import, and this upload is let go.
    const existing = kept ? store.live(kept.key) : undefined
    if (existing) {
      await rm(dir, { recursive: true, force: true })
      return c.json({ existing: summarize(existing) })
    }
    if (!readback.refusal && !existingAttachment && options.sourceFiles && readback.source !== 'selection') {
      await Promise.all(
        files.map(async (staged) => {
          if (staged.lastModified === null) return
          const stagedPath = path.join(dir, staged.name)
          const sha256 = await sha256File(stagedPath).catch(() => null)
          if (!sha256) return
          staged.sha256 = sha256
          const located = await options
            .sourceFiles!.locate({
              name: staged.originalName ?? staged.name,
              size: staged.size,
              lastModified: staged.lastModified,
              sha256,
            })
            .catch((): LocateSourceResult => ({}))
          if (located.source) staged.source = located.source
          else if (located.ambiguousSources?.length) staged.ambiguousSources = located.ambiguousSources
        }),
      )
    }
    const willListen = Boolean(!readback.refusal && options.listen && readback.source === 'audio')
    const meetingFirst = readback.kinds.includes('meeting') && (meeting || readback.kinds[0] === 'meeting')
    const willCategorize = Boolean(
      !meetingFirst &&
      !readback.refusal &&
      options.categorize &&
      readback.opening &&
      readback.source !== 'audio' &&
      readback.kinds.some((k) => k !== 'journal'),
    )
    const job: ImportJob = {
      id,
      file,
      files,
      readback,
      ...(meetingFirst && meetingSlot ? { meetingSlot } : {}),
      listen: null,
      ...(willListen || willCategorize ? { categoryPending: true } : {}),
      calendar: null,
      suggestedWhen,
      ...(captureWhen ? { captureWhen } : {}),
      ...(typeof filingDay === 'string' ? { day: filingDay } : {}),
      runKey: kept?.key ?? null,
      resume: kept?.resume ?? null,
      fields: null,
      state: readback.refusal ? 'failed' : 'new',
      plan: null,
      stage: null,
      tick: null,
      line: readback.refusal,
      title:
        files.length > 1 && !audioConversation && !videoPair
          ? readback.source === 'media' || readback.kinds[0] === 'moment'
            ? readback.summary
            : `${files.length} images`
          : titleOf(file, readback, suggestedWhen),
      result: null,
      error: readback.refusal,
      created: instantNow(),
    }
    const record = await store.add(job)

    // Saving a job writes its folder, so an answer that comes after the dialog was cancelled would bring the import back.
    const removed = () => store.get(id) !== record

    if (!readback.refusal) {
      if (willListen && options.listen) {
        record.categorized = options
          .listen(filePath, dir, meeting)
          .catch(() => null)
          .then(async (listen) => {
            if (removed()) return
            if (listen) {
              record.job.listen = listen
              store.emit(record, { type: 'listen', listen })
            }
            const judged = listen && (listen.category || listen.categoryConfidence !== undefined)
            const deferred = meeting || listen?.kind === 'meeting'
            await settleCategory(
              record,
              judged
                ? { category: listen.category ?? null, confidence: listen.categoryConfidence ?? 1 }
                : deferred
                  ? undefined
                  : null,
            )
          })
          .catch(() => {})
      }
      if (willCategorize && readback.opening) categorizePreview(record, readback.opening)
      // Each CAF clip is heard for its opening words, so the person names who
      // speaks in each by what it says, not by its file name.
      if (options.opening && audioConversation) {
        const clips = record.job.files ?? [record.job.file]
        const clipPaths = store.filePaths(record.job)
        for (const [index, staged] of clips.entries()) {
          void options
            .opening(clipPaths[index], dir)
            .then(async (opening) => {
              if (!opening || removed()) return
              staged.opening = opening
              if (record.job.file.name === staged.name) record.job.file.opening = opening
              store.emit(record, { type: 'opening', file: staged.name, opening })
              await store.persist(record.job)
            })
            .catch(() => {})
        }
      }
      if (options.calendar && !audioConversation && (!meeting || meetingSlot)) {
        void options
          .calendar(job.meetingSlot?.when ?? suggestedWhen, readback, job.meetingSlot)
          .then(async (calendar) => {
            if (!calendar || removed()) return
            record.job.calendar = calendar
            store.emit(record, { type: 'calendar', calendar })
            await store.persist(record.job)
          })
          .catch(() => {})
      }
    }

    return c.json({ job: summarize(job), options: dialogOptions() }, 201)
  })

  // A file offered as Meeting may be switched to Video or Message, which still use the preview.
  app.post('/:id/category', async (c) => {
    await loaded
    const record = store.get(c.req.param('id'))
    if (!record) return notFound(c)
    const { job } = record
    if (job.state === 'new' && job.readback.kinds.includes('meeting')) await ensurePreview(record)
    return c.json({ ok: true })
  })

  app.get('/', async (c) => {
    await loaded
    // Finished imports leave at the next look, once their moment has passed.
    await store.sweep(options.now?.())
    return c.json({ imports: (await store.list()).map(summarize) })
  })

  app.get('/audio-conversations', async (c) => {
    try {
      const day = c.req.query('day') ?? ''
      if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || new PlainDate(day).toString() !== day)
        return c.json({ message: 'Choose a valid day.' }, 400)
      return c.json({ conversations: (await options.audioConversations?.list(day)) ?? [] })
    } catch (error) {
      return c.json({ message: (error as Error).message }, 400)
    }
  })

  app.get('/:id', async (c) => {
    await loaded
    const record = store.get(c.req.param('id'))
    if (!record) return notFound(c)
    await store.waitForState(record)
    const { job } = record
    // A run that stopped left more to pick up than the upload showed; the
    // dialog opening again is when that is looked at.
    if (
      options.record &&
      !isAttachmentNote(job.readback.source, job.fields?.kind) &&
      ((job.files?.length ?? 1) === 1 || job.readback.source === 'imessage-audio') &&
      (job.state === 'failed' || job.state === 'cancelled') &&
      !job.readback.refusal
    ) {
      const kept = await options
        .record({
          path: store.filePath(job),
          key: job.runKey,
          ...(job.readback.source === 'imessage-audio' ? { paths: store.filePaths(job) } : {}),
        })
        .catch(() => null)
      if (kept) {
        job.runKey = kept.key
        job.resume = kept.resume
      }
    }
    return c.json({ job: summarize(job), options: dialogOptions() })
  })

  // Everything the job has said, then everything it says until it settles.
  app.get('/:id/events', async (c) => {
    await loaded
    const record = store.get(c.req.param('id'))
    if (!record) return notFound(c)
    return streamSSE(c, async (stream) => {
      await store.waitForState(record)
      let chain = Promise.resolve()
      const send = (event: { seq: number; type: string }) => {
        chain = chain.then(() =>
          stream.writeSSE({ id: String(event.seq), event: event.type, data: JSON.stringify(event) }),
        )
      }
      for (const event of record.events) send(event)
      if (!isSettled(record.job.state)) {
        await new Promise<void>((resolve) => {
          const off = store.subscribe(record, (event) => {
            send(event)
            if (event.type === 'state' && isSettled(event.state)) {
              off()
              resolve()
            }
          })
          stream.onAbort(() => {
            off()
            resolve()
          })
        })
      }
      await chain
    })
  })

  app.post('/:id/links', async (c) => {
    await loaded
    const record = store.get(c.req.param('id'))
    if (!record) return notFound(c)
    try {
      const body = await c.req.json()
      const values = linkValues(body.links)
      await withLinks(record.job.id, async () => {
        const added = values.filter((v) => !(record.job.links ?? []).includes(v))
        if (!options.links) throw new Error('Link saving is not available.')
        await options.links.validate(added)
        record.job.links = values
        record.job.linkError = null
        if (record.job.result) await saveLinks(record)
        else store.emit(record, { type: 'links', links: values, error: null })
        await store.persist(record.job)
      })
      return c.json({ job: summarize(record.job) })
    } catch (error) {
      return c.json({ message: (error as Error).message }, 400)
    }
  })

  // Start, with the answers the dialog collected. Again after a failure.
  app.post('/:id/start', async (c) => {
    await loaded
    const record = store.get(c.req.param('id'))
    if (!record) return notFound(c)
    const { job } = record
    if (job.state === 'running' || job.state === 'needs-you') {
      return c.json({ message: 'this import is already running' }, 409)
    }
    if (job.state === 'done') return c.json({ message: 'This import is already filed.' }, 409)
    if (job.readback.refusal) return c.json({ message: job.readback.refusal }, 400)
    const body = await c.req.json().catch(() => null)
    const fields = parseStart(body, job)
    if (typeof fields === 'string') return c.json({ message: fields }, 400)
    if (fields.kind === 'meeting' && (fields.categoryStated === false || body?.category === undefined)) {
      // The category belongs to the write-up review. Never adopt an opening guess from another kind.
      const previous =
        job.fields?.kind === 'meeting' && job.fields.categoryStated !== false ? job.fields.category : null
      fields.category = previous ?? 'Professional'
      fields.categoryStated = Boolean(previous)
    }
    if (fields.appendTo) {
      try {
        if (!options.audioConversations) throw new Error('Adding to a conversation is unavailable.')
        const destination = await options.audioConversations.get(fields.appendTo)
        fields.when = destination.when
        job.title = destination.title
      } catch (error) {
        return c.json({ message: (error as Error).message }, 400)
      }
    }
    // Destination validation can yield while another Start begins this same job.
    if (['running', 'needs-you', 'done'].includes(job.state))
      return c.json({ message: 'This import has already started.' }, 409)
    // One run per file, as at upload: two uploads of it staged before either started still start one at a time.
    const existing = job.runKey ? store.live(job.runKey) : undefined
    if (existing) {
      return c.json(
        { message: `This file is already importing as ${existing.title}. Finish or cancel that import first.` },
        409,
      )
    }

    if (body?.fileOrder !== undefined) {
      const order: unknown = body.fileOrder
      const files = job.files ?? [job.file]
      if (
        job.readback.source !== 'imessage-audio' ||
        !Array.isArray(order) ||
        order.length !== files.length ||
        new Set(order).size !== files.length ||
        order.some((name) => !files.some((file) => file.name === name))
      ) {
        return c.json({ message: 'Turn order must include each uploaded audio file exactly once.' }, 400)
      }
      if (files.some((file, index) => file.name !== order[index])) {
        job.files = order.map((name) => files.find((file) => file.name === name)!)
        job.file = job.files[0]
        // Order is part of the conversation's identity. The pipeline and resume lookup recompute it.
        job.runKey = null
        job.resume = null
      }
    }

    if (isAttachmentNote(job.readback.source, job.fields?.kind) && job.fields) {
      // A retry finishes the capture already saved, even after a restart or cancellation.
      if (JSON.stringify({ ...fields, fresh: false }) !== JSON.stringify({ ...job.fields, fresh: false })) {
        return c.json({ message: 'Retry with the saved details, then edit the note after it finishes.' }, 400)
      }
    }
    if (body?.rememberTrashSource === true && typeof fields.trashSource === 'boolean') {
      try {
        await options.trashOriginals?.write(fields.trashSource)
      } catch (error) {
        // The import goes ahead; unsaved, the dialog asks again next time.
        console.warn('Could not save whether imported originals go to Trash', error)
      }
    }
    job.fields = fields
    if (fields.summary) job.title = fields.summary
    job.plan = null
    job.stage = null
    job.tick = null
    if (!isAttachmentNote(job.readback.source, fields.kind)) {
      job.result = null
      job.linked = []
    }
    job.linkError = null
    if (!job.sourceTrash?.trashed.length) job.sourceTrash = undefined
    job.error = null
    job.line = 'Starting…'
    record.events = record.events.filter(
      (e) => e.type === 'listen' || e.type === 'category' || e.type === 'opening' || e.type === 'calendar',
    )
    await store.setState(record, 'running')
    // Named by its file: a restart waiting on the run says which one, even once its row is gone.
    const release = hold(`file import: ${job.file.name}`)

    const abort = new AbortController()
    record.abort = abort
    record.reply = null
    // A cancelled command can come back late, even after the import was started again: only the latest run is heard.
    const current = () => record.abort === abort

    // The run is one stream; each event lands on the job and goes out to the page.
    void (async (): Promise<RunOutcome> => {
      if (fields.kind !== 'meeting' && fields.categoryStated === false) {
        // Start can be pressed before sky has judged the category: the run takes the judgment, not a placeholder.
        if (fields.kind !== 'journal' && job.readback.kinds.includes('meeting')) await ensurePreview(record)
        else await record.categorized
        fields.category = job.categorySuggestion?.category ?? fields.category
        if (abort.signal.aborted) return { ok: false, message: 'Cancelled.' }
      }
      const run = options.run(job, store.filePaths(job), abort.signal, options.momentMedia)
      let step = await run.next()
      while (!step.done) {
        if (current()) relay(store, record, step.value)
        step = await run.next()
      }
      return step.value
    })()
      .then(
        (outcome): RunOutcome => outcome,
        (err): RunOutcome => ({ ok: false, message: err instanceof Error ? err.message : String(err) }),
      )
      .then(async (outcome) => {
        if (!current()) return
        record.reply = null
        record.abort = null
        record.job.tick = null
        if (outcome.ok) {
          await withLinks(record.job.id, async () => {
            if (outcome.title) record.job.title = outcome.title
            record.job.result = outcome.file
              ? { file: outcome.file, ...(outcome.files ? { files: outcome.files } : {}) }
              : null
            await saveLinks(record)
            await trashImportedSources(record, true)
            const action = record.job.fields?.appendTo ? 'Added to conversation' : 'Filed'
            record.job.line = outcome.file ? `${action} · ${path.basename(outcome.file).replace(/\.md$/, '')}` : action
            record.job.stage = null
            await store.setState(record, 'done')
          })
        } else {
          if (outcome.file) {
            await withLinks(record.job.id, async () => {
              record.job.result = { file: outcome.file!, ...(outcome.files ? { files: outcome.files } : {}) }
              await saveLinks(record)
              await trashImportedSources(record, false)
            })
          }
          record.job.error = outcome.message
          record.job.line = outcome.message
          await store.setState(record, 'failed')
        }
      })
      .finally(release)

    return c.json({ job: summarize(job) })
  })

  // The browser's answer to a parked question.
  app.post('/:id/answer', async (c) => {
    await loaded
    const record = store.get(c.req.param('id'))
    if (!record) return notFound(c)
    const body = (await c.req.json().catch(() => null)) as { promptId?: unknown; answer?: unknown } | null
    const promptId = typeof body?.promptId === 'string' ? body.promptId : ''
    if (!promptId) return c.json({ message: 'promptId is required' }, 400)
    const waiting = record.events.findLast((e) => e.type === 'prompt')
    const open = waiting?.type === 'prompt' && waiting.prompt.id === promptId && record.reply !== null
    if (!open || !record.reply) return c.json({ message: 'no question is waiting with that id' }, 404)
    let answer = body?.answer ?? null
    if (waiting.prompt.kind === 'meeting-review') {
      const review = waiting.prompt.prompt
      const fields = record.job.fields
      if (
        fields?.kind !== 'meeting' ||
        !answer ||
        typeof answer !== 'object' ||
        !('corrections' in answer) ||
        typeof answer.corrections !== 'string'
      )
        return c.json({ message: 'Review the meeting write-up before filing.' }, 400)
      let chosen = review.picked
      if ('category' in answer) {
        if (answer.category !== 'Professional' && answer.category !== 'Personal')
          return c.json({ message: 'Choose Professional or Personal for this meeting.' }, 400)
        chosen = answer.category
      }
      const corrections = answer.corrections.trim()
      if (!chosen && !corrections && askMeetingCategory(review))
        return c.json({ message: 'Choose Professional or Personal before filing this meeting.' }, 400)
      fields.category = chosen ?? 'Professional'
      fields.categoryStated = Boolean(chosen)
      answer = { corrections, category: fields.category }
    }
    const reply = record.reply
    record.reply = null
    reply(answer)
    // The answer rides along, so a page opened later can still say what was decided.
    store.emit(record, { type: 'answered', id: promptId, answer })
    record.job.line = progressLine(record.job.stage, record.job.tick) ?? 'Working…'
    await store.setState(record, 'running')
    return c.json({ job: summarize(record.job) })
  })

  app.post('/:id/cancel', async (c) => {
    await loaded
    const record = store.get(c.req.param('id'))
    if (!record) return notFound(c)
    if (record.job.state !== 'running' && record.job.state !== 'needs-you') {
      return c.json({ message: 'nothing is running' }, 409)
    }
    record.abort?.abort()
    record.abort = null
    record.reply = null
    record.job.error = 'Cancelled.'
    record.job.line = 'Cancelled.'
    await store.setState(record, 'cancelled')
    return c.json({ job: summarize(record.job) })
  })

  app.post('/:id/open', async (c) => {
    const origin = c.req.header('Origin')
    if ((origin && origin !== new URL(c.req.url).origin) || c.req.header('Sec-Fetch-Site') === 'cross-site')
      return c.json({ message: 'Open journals from the Sky app.' }, 403)
    await loaded
    const record = store.get(c.req.param('id'))
    if (!record) return notFound(c)
    const { job } = record
    if (job.state !== 'done' || job.fields?.kind !== 'journal' || !job.result)
      return c.json({ message: 'There are no completed journals to open.' }, 409)
    const openJournals = options.openJournals
    if (!openJournals) return c.json({ message: 'Opening browser tabs is unavailable.' }, 503)
    const body = await c.req.json().catch(() => null)
    const files = [...new Set(job.result.files?.length ? job.result.files : [job.result.file])]
    try {
      const current = openingJournals.get(job.id)
      if (current) await current
      else if (body?.once !== true || !job.journalsOpened) {
        const opening = (async () => {
          await openJournals(files)
          job.journalsOpened = true
          await store.persist(job)
        })()
        openingJournals.set(job.id, opening)
        try {
          await opening
        } finally {
          openingJournals.delete(job.id)
        }
      }
      return c.json({ opened: true, files })
    } catch (error) {
      return c.json({ message: (error as Error).message }, 503)
    }
  })

  app.post('/:id/undo', async (c) => {
    await loaded
    const record = store.get(c.req.param('id'))
    if (!record) return notFound(c)
    if (record.job.state !== 'done' || !record.job.canUndo || !options.undoAudio)
      return c.json({ message: 'There is no audio addition to undo.' }, 409)
    try {
      await options.undoAudio(record.job)
      record.job.canUndo = false
      record.job.undone = true
      await store.setState(record, 'done', { line: 'Audio addition undone.' })
      return c.json({ job: summarize(record.job) })
    } catch (error) {
      return c.json({ message: (error as Error).message }, 409)
    }
  })

  app.post('/:id/restore-source', async (c) => {
    const origin = c.req.header('Origin')
    if ((origin && origin !== new URL(c.req.url).origin) || c.req.header('Sec-Fetch-Site') === 'cross-site')
      return c.json({ message: 'Restore files from the Sky app.' }, 403)
    await loaded
    const id = c.req.param('id')
    const record = store.get(id)
    if (!record) return notFound(c)
    if (restoringSources.has(id)) {
      return c.json({ message: 'Already putting these files back.' }, 409)
    }
    const state = record.job.sourceTrash
    if (!state || state.trashed.length === 0 || state.restored || !options.sourceFiles)
      return c.json({ message: 'There is no trashed source file to put back.' }, 409)
    restoringSources.add(id)
    try {
      const remaining: TrashedSourceFile[] = []
      const problems: string[] = []
      for (const item of state.trashed) {
        try {
          const outcome = await options.sourceFiles.restore(item.from, item.to)
          if (outcome !== 'ok') {
            remaining.push(item)
            problems.push(`${item.name} has moved on and could not be put back in ${item.where}.`)
          }
        } catch (err) {
          remaining.push(item)
          const detail = err instanceof Error ? err.message : String(err)
          problems.push(`Could not put ${item.name} back in ${item.where}: ${detail}`)
        }
      }
      if (problems.length > 0) {
        record.job.sourceTrash = { ...state, trashed: remaining, restored: remaining.length === 0 }
        await store.persist(record.job)
        store.emit(record, { type: 'source-trash', sourceTrash: record.job.sourceTrash })
        return c.json({ message: problems.join(' '), job: summarize(record.job) }, 409)
      }
      record.job.sourceTrash = { ...state, restored: true }
      await store.persist(record.job)
      store.emit(record, { type: 'source-trash', sourceTrash: record.job.sourceTrash })
      return c.json({ job: summarize(record.job) })
    } finally {
      restoringSources.delete(id)
    }
  })

  app.post('/:id/remove', async (c) => {
    await loaded
    const record = store.get(c.req.param('id'))
    if (!record) return notFound(c)
    if (record.job.state === 'running' || record.job.state === 'needs-you') {
      return c.json({ message: 'still running — cancel it first' }, 409)
    }
    await store.remove(record.job.id)
    return c.json({ ok: true })
  })

  return app
}
