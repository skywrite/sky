/**
 * The import over the real notebook: uploads under the user-data directory,
 * the door commands run in-process with the browser answering their
 * questions, the first minute of a recording heard through the same
 * transcription call the pipeline uses, a screenshot's pixels read from its
 * header, and the day's calendar read the way the meeting check reads it.
 */

import { randomUUID } from 'node:crypto'
import { readFile, rm, writeFile } from 'node:fs/promises'
import * as path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { generateText } from 'ai'
import { transcribeAudio } from '#commands/all/audio/transcript/lib/audio.ts'
import { audioTurnsKey } from '#commands/all/audio/transcript/lib/audioTurns.ts'
import { transcriptionUploadLimit } from '#commands/all/audio/transcript/lib/models.ts'
import { peekTranscriptRun, sha256Of } from '#commands/all/audio/transcript/lib/transcriptRun.ts'
import { fetchDayMeetings } from '#commands/all/google/calendar/lib/dayMeetings.ts'
import {
  type AudioAppendUndo,
  listAudioConversations,
  readAudioConversation,
  undoAudioAppend,
} from '#commands/all/message/_lib/savedAudioConversation.ts'
import type { MomentMediaDeps } from '#commands/all/moment/lib/fromMedia.ts'
import MomentNewTask from '#commands/all/moment/new.ts'
import CommandContext from '#commands/lib/core/CommandContext.ts'
import type { CommandResult } from '#commands/lib/core/CommandResult.ts'
import { runCommand, type RunEvent, type RunOptions } from '#commands/lib/core/runCommand.ts'
import { EventOutput } from '#commands/lib/output/EventOutput.ts'
import { probeMedia, runFfmpeg } from '#lib/media/ffmpeg/mod.ts'
import { imageSize } from '#lib/media/image/mod.ts'
import { readAudioHeader } from '#lib/media/readAudioHeader.ts'
import { KeychainSecretsProvider } from '#lib/secrets/KeychainSecretsProvider.ts'
import { decisionModel, decisionModelByProfile, taskProfile } from '#shared/ai/decisions.ts'
import { aiModel } from '#shared/ai/models.ts'
import type * as ConfigModule from '#shared/config.ts'
import { loadSkyConfig } from '#shared/config/loader.ts'
import { setConfigValue } from '#shared/config/write.ts'
import { readTextFile } from '#shared/fs/mod.ts'
import { JournalTypes } from '#shared/models/Journal/mod.ts'
import type PeopleStore from '#shared/models/Store/PeopleStore/mod.ts'
import { dayDir, fetchNowSync } from '#shared/nbfs/mod.ts'
import notebookTimeOf from '#shared/nbfs/notebookTimeOf.ts'
import { Instant, PlainDate, PlainDateTime, ZonedDateTime } from '#universal/dates/nbdt/mod.ts'
import { currentTimezoneIANA } from '#universal/dates/timezones/mod.ts'
import type { MeetingSlot } from './jobs.ts'
import { meetingCategory, meetingEvent } from './meetingCategory.ts'
import type { ImportJob, ImportRoutesOptions, Listen, RunOutcome, StagedFile } from './mod.ts'
import { openJournals } from './openJournals.ts'
import {
  isMediaMoment,
  opening,
  type ReadBack,
  readAudio,
  readDocument,
  readImage,
  readIMessageAudio,
  readSrt,
  readText,
  readTranscript,
  readUnknown,
  readVideo,
  RECORDING_KINDS,
  type RecordingKind,
  sourceOf,
} from './readback.ts'
import { importCategory } from './recordingCategory.ts'
import { startArgs } from './startArgs.ts'
import { startOnSavedDay } from './startOnSavedDay.ts'

/** How long a recording sky listens to before guessing what it is. */
const LISTEN_SECONDS = 45

const GUESS: Record<RecordingKind, string> = {
  meeting: 'Sounds like a meeting recap.',
  journal: 'Sounds like a journal entry.',
  note: 'Sounds like a note to keep.',
  message: 'Sounds like a message to send.',
  event: 'Sounds like something that happened.',
  moment: 'Sounds like a personal moment.',
}

/** One word from a small model: which door the opening words point at. */
async function classify(text: string): Promise<RecordingKind> {
  const result = await generateText({
    ...aiModel('fast'),
    prompt: `Someone recorded a voice memo. Here is how it starts:

"""
${text}
"""

Which of these is it? Answer with exactly one word.
- meeting: a recap or notes of a meeting or call with other people
- journal: personal reflection — feelings, the day, lessons, gratitude
- note: an idea, a thought, or information to keep
- message: words dictated to be sent to someone
- event: something that happened, being logged
- moment: a personal memory, outing, or family moment to remember`,
  })
  const word = result.text
    .trim()
    .toLowerCase()
    .replace(/[^a-z]/g, '')
  return RECORDING_KINDS.includes(word as RecordingKind) ? (word as RecordingKind) : 'note'
}

/** The notebook's spelling of an instant. */
function notebookWhen(instant: ZonedDateTime, timeDir: string): string {
  try {
    const dt = fetchNowSync({ timeDir, now: instant }).plainDateTime
    const hours = Number(dt.time.split(':')[0])
    return Number.isFinite(hours) && hours < 48 ? dt.toString() : instant.plainDateTime.toString()
  } catch {
    return instant.plainDateTime.toString()
  }
}

/** Where a filed document is, relative to the notebook root. */
export function filedPaths(
  data: unknown,
  when: PlainDateTime,
  config: Pick<typeof ConfigModule, 'DIR_TIME' | 'DIR_BASE'>,
): string[] {
  const d = (data ?? {}) as { file?: unknown; filePath?: unknown; files?: unknown }
  const candidates = Array.isArray(d.files) ? d.files : [d.file, d.filePath]
  return [
    ...new Set(
      candidates
        .filter((v): v is string => typeof v === 'string' && v.length > 0)
        .map((rel) => {
          const absolute = path.isAbsolute(rel) ? rel : path.join(config.DIR_TIME, dayDir(when.plainDate), rel)
          return path.relative(config.DIR_BASE, absolute)
        }),
    ),
  ]
}

async function* runMomentFromMedia(
  context: CommandContext,
  args: Record<string, unknown>,
  rawArgs: { _: string[]; when?: string; category?: string },
  signal: AbortSignal,
  mediaDeps?: MomentMediaDeps,
): AsyncGenerator<RunEvent, CommandResult<{ file: string; summary: string }>, void> {
  const queue: RunEvent[] = []
  let wake: (() => void) | null = null
  const push = (event: RunEvent) => {
    queue.push(event)
    wake?.()
    wake = null
  }
  const forked = context.fork({
    output: new EventOutput(push, 'moment:new', 1),
    signal,
  })
  const cmd = new MomentNewTask()
  let settled = false
  const fromMediaList = Array.isArray(args.fromMedia)
    ? args.fromMedia.filter((v): v is string => typeof v === 'string' && v.trim().length > 0)
    : undefined
  const pending = cmd.run(
    {
      args: {
        summary: typeof args.summary === 'string' ? args.summary : undefined,
        fromMedia:
          typeof args.fromMedia === 'string'
            ? args.fromMedia
            : fromMediaList && fromMediaList.length > 0
              ? fromMediaList[0]
              : undefined,
        fromAudio: undefined,
        when: args.when as PlainDateTime,
        who: undefined,
        where: undefined,
        body: typeof args.body === 'string' ? args.body : undefined,
        tags: typeof args.tags === 'string' ? args.tags : undefined,
        category: typeof args.category === 'string' ? args.category : 'Personal Complete',
        noAutoTag: false,
        fresh: false,
      },
      context: forked,
      tasks: {} as never,
      rawArgs,
    },
    {
      ...mediaDeps,
      ...(fromMediaList && fromMediaList.length > 0 ? { mediaPaths: fromMediaList } : {}),
    },
  )
  const mark = () => {
    settled = true
    wake?.()
    wake = null
  }
  pending.then(mark, mark)

  while (true) {
    while (queue.length > 0) yield queue.shift()!
    if (settled) break
    await new Promise<void>((resolve) => {
      wake = resolve
    })
  }
  while (queue.length > 0) yield queue.shift()!
  return await pending
}

export function createImportHost(
  config: typeof ConfigModule,
  env: Record<string, string>,
  people?: () => PeopleStore | null | undefined,
): ImportRoutesOptions {
  const secrets = new KeychainSecretsProvider()

  const read: ImportRoutesOptions['read'] = async ({ path: filePath, name, size }) => {
    const source = sourceOf(name, await readAudioHeader(filePath))
    if (source === null) return readUnknown(name)
    if (source === 'transcript') return readTranscript(await readTextFile(filePath), name)
    if (source === 'srt') return readSrt(await readTextFile(filePath), name)
    if (source === 'text') return readText(await readTextFile(filePath), name)
    if (source === 'image') return readImage(size, await imageSize(filePath).catch(() => null), name)
    if (source === 'document') return readDocument(name)
    const info = await probeMedia(filePath).catch(() => null)
    const limit = transcriptionUploadLimit(loadSkyConfig().ai.models.transcription)
    const audio =
      info?.hasVideo || (source === 'video' && !info)
        ? readVideo(info?.durationSeconds ?? null)
        : info?.formatName?.split(',').includes('caf')
          ? readIMessageAudio(size, info.durationSeconds, limit)
          : readAudio(size, info?.durationSeconds ?? null, limit)
    if (audio.refusal) return audio
    if (!info || !info.hasAudio)
      return {
        ...audio,
        kinds: [],
        refusal: !info
          ? 'The recording could not be read. Try exporting it again.'
          : audio.source === 'video'
            ? `${name} has no audio track. Drop it together with an SRT, VTT or TXT transcript, or choose a recording with audio.`
            : 'This file has no audio track.',
      }
    return info.capturedAt ? { ...audio, recordedAt: info.capturedAt } : audio
  }

  // A transcript's clock is its end; a recording's is when it stopped. Either
  // way the start is that less the length, spelled in notebook time. A
  // transcript whose cues stamp the time of day says itself when it began.
  const suggestWhen = (file: StagedFile, readback: ReadBack): string => {
    if (readback.source === 'document') return notebookWhen(ZonedDateTime.now(), config.DIR_TIME)
    // A phone's own record of when recording began outlasts the copy that resets the file's clock.
    if (readback.recordedAt)
      return notebookTimeOf(Instant.from(readback.recordedAt), currentTimezoneIANA(), config.DIR_TIME).toString()
    const end = file.lastModified ?? Date.now()
    if (readback.clockStartSeconds !== null) {
      return notebookWhen(startOnSavedDay(end, readback.clockStartSeconds), config.DIR_TIME)
    }
    const start =
      readback.durationMinutes && readback.source !== 'imessage-audio'
        ? end - Math.round(readback.durationMinutes * 60_000)
        : end
    return notebookWhen(new ZonedDateTime(new Date(start)), config.DIR_TIME)
  }

  // The first LISTEN_SECONDS of a recording, transcribed. The scratch clip is
  // named apart: a CAF group's clips are heard at once in the same job dir.
  const hear = async (filePath: string, jobDir: string): Promise<string> => {
    const clip = path.join(jobDir, `listen-${randomUUID()}.wav`)
    try {
      await runFfmpeg('ffmpeg', ['-y', '-i', filePath, '-t', String(LISTEN_SECONDS), '-ac', '1', '-ar', '16000', clip])
      return (await transcribeAudio(await readFile(clip), 'listen.wav')).text.trim()
    } finally {
      await rm(clip, { force: true })
    }
  }

  const listen = async (filePath: string, jobDir: string, meeting: boolean): Promise<Listen | null> => {
    const heard = await hear(filePath, jobDir)
    if (!heard) return null
    const kind = await classify(heard)
    const guess =
      meeting || kind === 'meeting' ? undefined : await importCategory(decisionModel('default', { secrets }), heard)
    return {
      kind,
      opening: opening(heard),
      guess: GUESS[kind],
      ...(guess?.category ? { category: guess.category } : {}),
      ...(guess ? { categoryConfidence: guess.confidence } : {}),
    }
  }

  const categorize: ImportRoutesOptions['categorize'] = ({ opening: text, fileName }) =>
    importCategory(decisionModel('default', { secrets }), text, { fileName })

  // A CAF clip: its opening words alone. It is a message; no kind to guess.
  const clipOpening = async (filePath: string, jobDir: string): Promise<string | null> => {
    const heard = await hear(filePath, jobDir)
    return heard ? opening(heard) : null
  }

  // Retain the provider event locally for review. Its description and addresses stay off the job and event stream.
  const matches = new WeakMap<ReadBack, { when: string; match: Promise<ReturnType<typeof meetingEvent>> }>()
  const lookup = (when: string, readback: ReadBack, slot?: MeetingSlot) => {
    const cached = matches.get(readback)
    if (cached?.when === when) return cached.match
    const match = fetchDayMeetings(secrets, new PlainDate(when.slice(0, 10)), config.DIR_TIME)
      .then(({ meetings }) => meetingEvent(meetings, when, slot, readback.source === 'audio'))
      .catch(() => null)
    matches.set(readback, { when, match })
    return match
  }
  const calendar: ImportRoutesOptions['calendar'] = async (when, readback, slot) => {
    // A screenshot or a dragged text is a conversation, and an .srt a video,
    // not a meeting; and a dragged text's time is only when it was dropped.
    // The calendar has nothing to say about any of them.
    if (['image', 'srt', 'video', 'selection', 'document', 'imessage-audio'].includes(readback.source)) return null
    const match = await lookup(when, readback, slot)
    if (!match) return null
    const { event, relation } = match
    return {
      title: event.title,
      start: event.start.slice(11, 16),
      end: event.end ? event.end.slice(11, 16) : null,
      who: event.attendees.filter((a) => !a.self).map((a) => a.name ?? a.email.split('@')[0]),
      relation,
    }
  }

  // The pipeline's run record for the file — what an earlier run of the same
  // bytes left to pick up. Keyed at upload, so a run that has since moved the
  // file into the attachments is still found by its key.
  const record: ImportRoutesOptions['record'] = async ({ path: filePath, paths, key }) => {
    const runKey = key ?? (paths ? await audioTurnsKey(paths) : await sha256Of(filePath))
    const resume = await peekTranscriptRun(runKey)
    return {
      key: runKey,
      // Audio messages need only paragraph breaks after the names review, never a write-up.
      resume: paths && resume && resume.step !== 'Checking names' ? { ...resume, step: 'Formatting message' } : resume,
    }
  }

  const run = async function* (
    job: ImportJob,
    filePaths: string[],
    signal: AbortSignal,
    mediaDeps?: MomentMediaDeps,
  ): AsyncGenerator<RunEvent, RunOutcome, void> {
    const fields = job.fields
    if (!fields) return { ok: false, message: 'nothing to start with' }
    if (!job.readback.kinds.includes(fields.kind)) {
      return { ok: false, message: `this file cannot be filed as a ${fields.kind}` }
    }

    // A when the person changed goes as stated, and the command keeps it over
    // anything the words say; left as proposed, it goes as the file's clock.
    const { command, args, rawArgs } = startArgs(
      {
        source: job.readback.source,
        runKey: job.runKey,
        suggestedWhen: job.suggestedWhen,
        calendar: job.calendar,
        id: job.id,
      },
      fields,
      filePaths,
    )
    const serverContext = CommandContext.server(config, env)
    const reviewCategory: RunOptions['meetingCategory'] = async (draft) => {
      // A choice at the check survives corrections, retries and a restart. Older jobs have no stated flag.
      if (fields.categoryStated !== false) return { picked: fields.category, guess: null }
      try {
        const when = draft.when?.replace('T', ' ').slice(0, 16) || fields.when
        const slot = job.meetingSlot?.when === when ? job.meetingSlot : undefined
        const useCalendar = !fields.dayStated && (job.readback.source !== 'selection' || Boolean(rawArgs.when))
        const match = useCalendar
          ? await Promise.race([lookup(when, job.readback, slot), delay(2500, null, { signal, ref: false })])
          : null
        signal.throwIfAborted()
        const event = match?.event
        const settings = loadSkyConfig()
        const model = decisionModelByProfile(taskProfile('meeting-category', settings.ai), { secrets })
        const guess = await meetingCategory(model, draft, {
          event,
          calendarTitle: slot?.title,
          accountCategory: event && settings.google?.accountCategories?.[event.account.trim().toLowerCase()],
          people: people?.(),
          signal,
        })
        return { guess, picked: null }
      } catch {
        return { guess: null, picked: null }
      }
    }
    const result =
      command === 'moment:new' && isMediaMoment(job.readback.source, fields.kind)
        ? yield* runMomentFromMedia(serverContext, args, rawArgs, signal, mediaDeps)
        : yield* runCommand(command, {
            context: serverContext,
            args,
            rawArgs,
            signal,
            meetingCategory: command === 'meeting:new' ? reviewCategory : undefined,
          })
    const files = filedPaths(result.data, PlainDateTime.fromString(fields.when.slice(0, 16)), config)
    const file = files[0] ?? null
    if (!result.ok) return { ok: false, message: result.message ?? `${command} did not finish`, file, files }
    if (fields.appendTo) {
      const data = result.data as { added?: number; undo?: AudioAppendUndo } | undefined
      job.audioAdded = data?.added ?? 0
      if (data?.undo) {
        // The receipt lives with this temporary import and leaves when the completed job expires.
        await writeFile(
          path.join(config.DIR_USER_DATA, 'imports', job.id, 'append-undo.json'),
          JSON.stringify(data.undo),
        )
        job.canUndo = true
      }
    }
    const title =
      typeof (result.data as { summary?: unknown } | undefined)?.summary === 'string'
        ? (result.data as { summary?: string }).summary?.trim() || undefined
        : undefined
    return { ok: true, file, files, ...(title ? { title } : {}) }
  }

  return {
    openJournals: (files) => openJournals(files, config.PORT_SERVER),
    audioConversations: {
      list: (day) => listAudioConversations(config, day),
      get: async (file) => (await readAudioConversation(config, file)).conversation,
    },
    undoAudio: async (job) => {
      if (!job.fields?.appendTo) throw new Error('There is no audio addition to undo.')
      const receipt = JSON.parse(
        await readFile(path.join(config.DIR_USER_DATA, 'imports', job.id, 'append-undo.json'), 'utf8'),
      ) as AudioAppendUndo
      await undoAudioAppend(config, job.fields.appendTo, receipt)
    },
    dir: path.join(config.DIR_USER_DATA, 'imports'),
    read,
    suggestWhen,
    captureWhen: () => notebookWhen(ZonedDateTime.now(), config.DIR_TIME),
    listen,
    categorize,
    opening: clipOpening,
    calendar,
    trashOriginals: {
      read: () => loadSkyConfig().trashImportedOriginals,
      write: (enabled) => setConfigValue(['trashImportedOriginals'], enabled),
    },
    record,
    run,
    journalTypes: [...JournalTypes],
  }
}
