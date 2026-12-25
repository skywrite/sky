/**
 * What a start of an import runs: the door command for the kind chosen,
 * its arguments, and — kept apart — what the person actually said.
 *
 * A recording can be filed as any kind: the meeting and event doors take it
 * as --from-voice-memo, the rest as --from-audio. A transcript is a meeting,
 * a video — a Zoom Clip's — or a journal, each by --from-zoom-vtt.
 * Text — a .txt, or a text dragged onto the day — is a meeting or a message,
 * each by --from-text. Images become messages or notes, by --from-image. An .srt is
 * a video, by --from-srt.
 *
 * The dialog's When arrives either as sky's own proposal, untouched, or as
 * a value the person changed or chose by dropping on a calendar slot.
 * A drop on the Meetings section chooses only the day, not the clock time.
 * The person's choice goes as a raw
 * argument, which the doors read as a stated start that wins over anything
 * the words say. The proposal goes as what it is, the file's clock: the
 * pipeline gives the model that fact to resolve the words against, and
 * falls back on it only when the words give no time. A dragged text has
 * no clock of its own — its proposal is when it was dropped — so none goes.
 */

import { basename } from 'node:path'
import { documentWorkWhen, isAttachmentNote } from '#commands/all/notes/lib/documentInput.ts'
import { PlainDateTime } from '#universal/dates/nbdt/mod.ts'
import { matchedCalendarDuration } from './calendarDuration.ts'
import type { CalendarMatch, StartFields } from './jobs.ts'
import { isMediaMoment, type ReadBack } from './readback.ts'

export interface StartContext {
  /** What was staged: a recording, a transcript, a video's .srt, a notetaker's text, a screenshot, or a dragged text */
  source: ReadBack['source']
  /** The pipeline's record key for the file; null when the host keeps none */
  runKey: string | null
  /** The when sky proposed, notebook time, YYYY-MM-DD HH:MM */
  suggestedWhen: string
  /** Calendar event matched to the upload, if any */
  calendar?: CalendarMatch | null
  id?: string
}

export interface StartArgs {
  command: string
  args: Record<string, unknown>
  /** What the person typed, as the command line would carry it */
  rawArgs: { _: string[]; when?: string; category?: string }
}

/** The door and its arguments for the fields the dialog settled. */
export function startArgs(job: StartContext, fields: StartFields, input: string | string[]): StartArgs {
  const filePaths = typeof input === 'string' ? [input] : input
  const filePath = filePaths[0]
  if (job.source === 'imessage-audio' && fields.appendTo) {
    return {
      command: 'message:append',
      args: {
        file: fields.appendTo,
        fromAudioTurns: filePaths,
        audioSpeakers: filePaths.map((file) => fields.audioSpeakers?.[basename(file)] ?? ''),
        fresh: fields.fresh,
      },
      rawArgs: { _: [] },
    }
  }
  if (isAttachmentNote(job.source, fields.kind)) {
    const work = documentWorkWhen(fields.when)
    return {
      command: 'notes:new',
      args: {
        ...(job.source === 'image' ? { fromImage: filePaths.join(',') } : { fromFile: filePath }),
        summary: fields.summary,
        body: fields.body,
        ...(fields.tags ? { tags: fields.tags } : {}),
        workWhen: work.toString(),
        when: work.datetime,
        category: `${fields.category} Complete`,
        run: job.id,
      },
      rawArgs: { _: [], when: work.datetime.toString() },
    }
  }
  const when = PlainDateTime.fromString(fields.when)
  const category = `${fields.category} Complete`
  const { fresh } = fields
  // A section drop changes the date without stating the proposed clock time.
  const day = fields.kind === 'meeting' && fields.dayStated ? when.plainDate.toString() : undefined
  const proposedWhen = day ? `${day} ${job.suggestedWhen.split(' ')[1]}` : job.suggestedWhen
  const stated = fields.whenStated === true || fields.when !== proposedWhen
  const rawArgs = stated ? { _: [], when: fields.when } : { _: [] }
  const text = job.source === 'text' || job.source === 'selection'
  switch (fields.kind) {
    case 'meeting': {
      const defaultDuration =
        fields.calendarDurationMinutes ??
        matchedCalendarDuration({
          calendar: job.calendar,
          suggestedWhen: job.suggestedWhen,
          when: fields.when,
          dayStated: fields.dayStated,
        }) ??
        undefined
      return {
        command: 'meeting:new',
        args: {
          ...(job.source === 'transcript'
            ? { fromZoomVtt: filePath }
            : text
              ? { fromText: filePath }
              : { fromVoiceMemo: filePath }),
          category,
          when,
          fresh,
          run: job.runKey ?? undefined,
          ...(day ? { day } : {}),
          ...(stated || job.source === 'selection' ? {} : { clock: job.suggestedWhen }),
          ...(defaultDuration !== undefined ? { defaultDuration } : {}),
        },
        rawArgs,
      }
    }
    case 'journal':
      return {
        command: 'journal:new',
        args: {
          ...(job.source === 'video'
            ? { fromVideo: filePath }
            : job.source === 'transcript'
              ? { fromZoomVtt: filePath }
              : { fromAudio: filePath }),
          split: 'auto',
          when,
          fresh,
        },
        rawArgs,
      }
    case 'note':
      return { command: 'notes:new', args: { fromAudio: filePath, category, when, fresh }, rawArgs }
    case 'message':
      return {
        command: 'message:new',
        args: {
          ...(job.source === 'image'
            ? { fromImage: filePaths.join(',') }
            : job.source === 'imessage-audio'
              ? {
                  fromAudioTurns: filePaths,
                  audioSpeakers: filePaths.map((file) => fields.audioSpeakers?.[basename(file)] ?? ''),
                  medium: 'iMessage Audio',
                  ...(fields.to ? { to: fields.to } : {}),
                }
              : text
                ? { fromText: filePath }
                : { fromAudio: filePath }),
          category,
          when,
          fresh,
        },
        rawArgs: fields.categoryStated === false ? rawArgs : { ...rawArgs, category },
      }
    case 'event':
      return { command: 'event:new', args: { fromVoiceMemo: filePath, category, when, fresh }, rawArgs }
    case 'moment':
      if (isMediaMoment(job.source, fields.kind)) {
        return {
          command: 'moment:new',
          args: {
            fromMedia: filePaths.join(','),
            ...(fields.summary?.trim() ? { summary: fields.summary.trim() } : {}),
            ...(fields.body?.trim() ? { body: fields.body.trim() } : {}),
            ...(fields.tags ? { tags: fields.tags } : {}),
            category,
            when,
          },
          rawArgs,
        }
      }
      return { command: 'moment:new', args: { fromVoiceMemo: filePath, category, when, fresh }, rawArgs }
    case 'video': {
      // A pair is staged transcript first. A lone recording has no caption input.
      const videoFile = job.source === 'video' ? filePath : filePaths[1]
      const transcript =
        job.source === 'video'
          ? {}
          : job.source === 'srt'
            ? { fromSrt: filePath }
            : text
              ? { fromText: filePath }
              : { fromZoomVtt: filePath }
      return {
        command: 'video:new',
        args: {
          ...transcript,
          ...(videoFile ? { videoFile } : {}),
          ...(fields.videoUrl ? { url: fields.videoUrl } : {}),
          ...(fields.recordedAt ? { recordedAt: fields.recordedAt } : {}),
          ...(fields.acceptAllReviews ? { acceptAllReviews: true } : {}),
          category,
          when,
          fresh,
          run: job.runKey ?? undefined,
          ...(stated ? {} : { clock: fields.when }),
        },
        rawArgs,
      }
    }
  }
}
