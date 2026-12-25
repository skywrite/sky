/**
 * What a dropped file is, read before anything runs: instant and local.
 *
 * A transcript — a Zoom .vtt, or a video's .srt — is parsed for its length,
 * speakers and turns; a notetaker's text for its stamped turns; a recording
 * only for its size here — its length comes from the file's own container,
 * which the host probes; a screenshot for its size and the pixels its
 * header states; text dragged onto the day for its lines and its first
 * words. The result is what the confirm dialog says back, and the refusals
 * are the sentences a file that cannot be imported gets instead of a wait.
 */

import * as path from 'node:path'
import { TRANSCRIPTION_MODELS } from '#commands/all/audio/transcript/lib/models.ts'
import { isRtf, stampedDurationMinutes, turnStamps } from '#commands/all/audio/transcript/lib/plainText.ts'
import SRT from '#commands/all/audio/transcript/lib/SRT/mod.ts'
import ZoomVTT from '#commands/all/audio/transcript/lib/ZoomVTT/mod.ts'
import { isNoteDocument, NOTE_IMAGE_EXTENSIONS } from '#commands/all/notes/lib/documentInput.ts'
import { audioContainerFromHeader } from '#lib/media/audioHeader.ts'
import { VIDEO_EXTENSIONS } from '#lib/media/video.ts'

/** The kinds a recording may be filed as: every door that takes audio. */
export type RecordingKind = 'meeting' | 'journal' | 'note' | 'message' | 'event' | 'moment'
/** A video can arrive as a recording or a transcript. */
export type ImportKind = RecordingKind | 'video'
/** What arrived: a file, or text dragged onto the day (`selection`). */
export type ImportSource =
  | 'transcript'
  | 'srt'
  | 'text'
  | 'audio'
  | 'video'
  | 'media'
  | 'imessage-audio'
  | 'image'
  | 'selection'
  | 'document'

export const RECORDING_KINDS: RecordingKind[] = ['meeting', 'journal', 'note', 'message', 'event', 'moment']
export const VIDEO_KINDS: ImportKind[] = ['video', 'journal', 'moment']
export const IMAGE_KINDS: ImportKind[] = ['message', 'note', 'moment']
export const PHOTO_KINDS: ImportKind[] = ['moment', 'message', 'note']
export const KINDS: ImportKind[] = [...RECORDING_KINDS, 'video']

const CAMERA_PHOTO_EXTENSIONS = new Set(['.jpg', '.jpeg', '.heic', '.heif', '.tif', '.tiff', '.avif'])
const SCREENSHOT_NAME_RE =
  /(?:^|[^a-z])(?:screen[-_ ]?shot|clean[-_ ]?shot|chat|slack|imessage|signal|whatsapp)(?:$|[^a-z])/i
const CAMERA_STEM_RE = /^(?:img|dsc|dscf|dscn|pxl|mvimg|photo|dcim)[-_ ]?\d+/i

/** Whether a dropped image filename looks like a camera photo (defaulting to Moment) rather than a screenshot. */
export function isLikelyPhotoName(name: string): boolean {
  const base = path.basename(name)
  if (SCREENSHOT_NAME_RE.test(base)) return false
  const ext = path.extname(base).toLowerCase()
  return CAMERA_PHOTO_EXTENSIONS.has(ext) || CAMERA_STEM_RE.test(base)
}

/** Max file size for a single photo dropped directly as a Moment (sharp handles local resizing). */
export const PHOTO_MOMENT_LIMIT_BYTES = 100 * 1024 * 1024

/** Whether this import files photos and/or short video clips as a Moment. */
export function isMediaMoment(source: string, kind?: string): boolean {
  return kind === 'moment' && (source === 'image' || source === 'video' || source === 'media')
}

export const AUDIO_EXTENSIONS = ['.m4a', '.mp3', '.wav', '.aac', '.ogg', '.flac', '.webm', '.mp4', '.caf']

/** The default cap; production reads the selected provider's limit for each upload. */
export const AUDIO_LIMIT_BYTES = TRANSCRIPTION_MODELS[0].maxUploadMb * 1024 * 1024

/** What the vision model reads, and HEIC, which the door converts before it does. */
export const IMAGE_EXTENSIONS = NOTE_IMAGE_EXTENSIONS

/** The model takes 10 MB of base64 per image; that is this many bytes of file. */
export const IMAGE_LIMIT_BYTES = 7.5 * 1024 * 1024

const OPENING_CHARS = 200

/** The first words, cut at a word. */
export function opening(text: string): string {
  const flat = text.replace(/\s+/g, ' ').trim()
  if (flat.length <= OPENING_CHARS) return flat
  const cut = flat.slice(0, OPENING_CHARS)
  return `${cut.slice(0, cut.lastIndexOf(' ') > 40 ? cut.lastIndexOf(' ') : OPENING_CHARS)}…`
}

export interface ReadBack {
  source: ImportSource
  /** The kinds this file may be filed as — a transcript is a meeting, a video or a journal, a recording could be anything */
  kinds: ImportKind[]
  /** One line: "Zoom transcript · 47 minutes · 212 turns" */
  summary: string
  /** A second line when there is one: the speakers */
  detail: string | null
  /** First ~200 characters of dialogue or text for quick confirmation in the dialog */
  opening?: string
  durationMinutes: number | null
  /** The time of day the transcript began, in seconds since midnight, when its cues stamp the clock; null when they count from zero */
  clockStartSeconds: number | null
  /** When an Apple camera or recorder began this recording, as it wrote down (RFC 3339 with the recording's offset); absent when it didn't */
  recordedAt?: string
  speakers: string[]
  /** Why the file cannot be imported, in a sentence; null when it can */
  refusal: string | null
}

/** Contents win for recordings. The filename only hints at the remaining import families. */
export function sourceOf(name: string, header?: Uint8Array): ImportSource | null {
  const container = header ? audioContainerFromHeader(header) : null
  if (container === 'caf') return 'imessage-audio'
  const ext = path.extname(name).toLowerCase()
  if (VIDEO_EXTENSIONS.some((video) => video === ext)) return 'video'
  if (container) return 'audio'
  if (ext === '.vtt') return 'transcript'
  if (ext === '.srt') return 'srt'
  if (ext === '.txt') return 'text'
  if (AUDIO_EXTENSIONS.includes(ext)) return 'audio'
  if (IMAGE_EXTENSIONS.includes(ext)) return 'image'
  if (isNoteDocument(name)) return 'document'
  return null
}

export function readDocument(name: string): ReadBack {
  return {
    source: 'document',
    kinds: ['note'],
    summary: `${path.extname(name).slice(1).toUpperCase()} document`,
    detail: null,
    durationMinutes: null,
    clockStartSeconds: null,
    speakers: [],
    refusal: null,
  }
}

/** "47 minutes", "4 min 12 s", "under a minute" */
export function lengthLabel(seconds: number | null): string | null {
  if (seconds === null || !Number.isFinite(seconds)) return null
  if (seconds < 60) return 'under a minute'
  const minutes = Math.floor(seconds / 60)
  const rest = Math.round(seconds % 60)
  if (minutes >= 10 || rest === 0) return `${minutes} minute${minutes === 1 ? '' : 's'}`
  return `${minutes} min ${rest} s`
}

function refused(source: ImportSource, refusal: string): ReadBack {
  return {
    source,
    kinds: [],
    summary: '',
    detail: null,
    durationMinutes: null,
    clockStartSeconds: null,
    speakers: [],
    refusal,
  }
}

function counted(count: number, what: string): string {
  return `${count} ${what}${count === 1 ? '' : 's'}`
}

/** The first words of parsed transcript turns, cut cleanly for previewing. */
function turnsOpening(turns: ReadonlyArray<{ speaker: string | null; text: string }>): string | undefined {
  const snippet = turns
    .slice(0, 6)
    .map((turn) => (turn.speaker ? `${turn.speaker}: ${turn.text}` : turn.text))
    .join(' ')
    .trim()
  return snippet ? opening(snippet) : undefined
}

/**
 * VTT contents: Zoom's transcript, or a captioner's headerless one, in a .vtt
 * or .txt. A meeting's cues name who is talking; a Zoom Clip's name no one,
 * so one that names no speaker is offered as a video first. Either may be a
 * journal someone recorded, offered last.
 */
export function readTranscript(text: string, name: string): ReadBack {
  if (!ZoomVTT.isVtt(text)) {
    const why = SRT.isSrt(text) ? 'is an SRT transcript — save it as .srt' : 'is not a WebVTT transcript'
    return refused('transcript', `${name} ${why}.`)
  }
  const vtt = ZoomVTT.parse(text)
  if (!vtt.cues.some((cue) => cue.text.trim())) return refused('transcript', `${name} has no transcript dialogue.`)
  const minutes = vtt.durationMinutes
  const speakers = vtt.speakers
  const length = minutes === null ? null : lengthLabel(minutes * 60)
  const zoom = vtt.hasHeader && vtt.looksLikeZoomDialect
  const parts = [zoom ? 'Zoom transcript' : 'Transcript', length, counted(vtt.turns.length, 'turn')]
  const preview = turnsOpening(vtt.turns)
  return {
    source: 'transcript',
    kinds: vtt.namesSpeakers ? ['meeting', 'video', 'journal'] : ['video', 'meeting', 'journal'],
    summary: parts.filter((p): p is string => Boolean(p)).join(' · '),
    detail: speakers.length > 0 ? speakers.join(', ') : null,
    ...(preview ? { opening: preview } : {}),
    durationMinutes: minutes,
    clockStartSeconds: vtt.hasHeader ? null : vtt.startSeconds,
    speakers,
    refusal: null,
  }
}

/**
 * An .srt: a video's transcript — a Loom's, a caption file's — read the way a
 * .vtt is, and offered as a video. Its cues count from the start of the
 * recording, so it says nothing about the clock.
 */
export function readSrt(text: string, name: string): ReadBack {
  if (ZoomVTT.isVtt(text)) return refused('srt', `${name} is a WebVTT transcript — save it as .vtt.`)
  if (!SRT.isSrt(text)) return refused('srt', `${name} is not an SRT transcript.`)
  const srt = SRT.parse(text)
  const minutes = srt.durationMinutes
  const speakers = srt.speakers
  const turns = srt.turns()
  const length = minutes === null ? null : lengthLabel(minutes * 60)
  const parts = ['Transcript', length, counted(turns.length, 'turn')]
  const preview = turnsOpening(turns)
  return {
    source: 'srt',
    kinds: ['video'],
    summary: parts.filter((p): p is string => Boolean(p)).join(' · '),
    detail: speakers.length > 0 ? speakers.join(', ') : null,
    ...(preview ? { opening: preview } : {}),
    durationMinutes: minutes,
    clockStartSeconds: null,
    speakers,
    refusal: null,
  }
}

/**
 * A .txt may be Zoom's VTT export, or a notetaker's copy of speaker lines.
 * Plain text is offered as a meeting first, and as a message: a conversation
 * saved as text, a chat's export, is a .txt too.
 */
export function readText(text: string, name: string): ReadBack {
  if (ZoomVTT.isVtt(text)) return readTranscript(text, name)
  if (SRT.isSrt(text)) return refused('text', `${name} is an SRT transcript — save it as .srt.`)
  if (isRtf(text)) return refused('text', `${name} is RTF, not plain text. Convert it to .txt first.`)
  if (!text.trim()) return refused('text', `${name} is empty.`)
  const stamps = turnStamps(text)
  const minutes = stampedDurationMinutes(stamps)
  const length = minutes === null ? null : lengthLabel(minutes * 60)
  const parts = ['Notetaker text', length, stamps.length > 0 ? counted(stamps.length, 'stamped turn') : null]
  return {
    source: 'text',
    kinds: ['meeting', 'message', 'video'],
    summary: parts.filter((p): p is string => Boolean(p)).join(' · '),
    detail: null,
    opening: opening(text),
    durationMinutes: minutes,
    clockStartSeconds: null,
    speakers: [],
    refusal: null,
  }
}

/**
 * Text dragged onto the day: most often a conversation selected in a
 * messaging app, so a message comes first — unless its lines carry a
 * notetaker's stamps, which make it a meeting's transcript. Its detail is
 * its first words, since a selection has no name to show.
 */
export function readSelection(text: string): ReadBack {
  if (ZoomVTT.isVtt(text))
    return refused('selection', 'The text is a WebVTT transcript — save it as .vtt and drop the file.')
  if (SRT.isSrt(text)) return refused('selection', 'The text is an SRT transcript — save it as .srt and drop the file.')
  const lines = text.split('\n').filter((line) => line.trim()).length
  const stamps = turnStamps(text)
  const minutes = stampedDurationMinutes(stamps)
  const length = minutes === null ? null : lengthLabel(minutes * 60)
  const parts = [
    'Text',
    counted(lines, 'line'),
    length,
    stamps.length > 0 ? counted(stamps.length, 'stamped turn') : null,
  ]
  const preview = opening(text)
  return {
    source: 'selection',
    kinds: stamps.length > 0 ? ['meeting', 'message'] : ['message', 'meeting'],
    summary: parts.filter((p): p is string => Boolean(p)).join(' · '),
    detail: preview,
    opening: preview,
    durationMinutes: minutes,
    clockStartSeconds: null,
    speakers: [],
    refusal: null,
  }
}

/** A recording: its length from the container when the host could read it, its size always. */
export function readAudio(sizeBytes: number, durationSeconds: number | null, limitBytes = AUDIO_LIMIT_BYTES): ReadBack {
  if (sizeBytes > limitBytes) {
    const mb = (sizeBytes / 1024 / 1024).toFixed(0)
    const limitMb = limitBytes / 1024 / 1024
    return refused(
      'audio',
      `The recording is ${mb} MB, over the ${limitMb} MB limit. Trim it, or record shorter parts.`,
    )
  }
  const length = lengthLabel(durationSeconds)
  return {
    source: 'audio',
    kinds: [...RECORDING_KINDS],
    summary: ['Voice memo', length].filter((p): p is string => Boolean(p)).join(' · '),
    detail: null,
    durationMinutes: durationSeconds === null ? null : Math.round((durationSeconds / 60) * 10) / 10,
    clockStartSeconds: null,
    speakers: [],
    refusal: null,
  }
}

/** Video bytes stay local; the transcription limit applies to the extracted audio. */
export function readVideo(durationSeconds: number | null): ReadBack {
  return {
    ...readAudio(0, durationSeconds),
    source: 'video',
    kinds: [...VIDEO_KINDS],
    summary: ['Video recording', lengthLabel(durationSeconds)].filter(Boolean).join(' · '),
  }
}

/** CAF clips dropped from Messages are conversation turns, never dictated meeting notes. */
export function readIMessageAudio(
  sizeBytes: number,
  durationSeconds: number | null,
  limitBytes = AUDIO_LIMIT_BYTES,
): ReadBack {
  const audio = readAudio(sizeBytes, durationSeconds, limitBytes)
  return {
    ...audio,
    source: 'imessage-audio',
    kinds: audio.refusal ? [] : ['message'],
    summary: ['iMessage Audio', lengthLabel(durationSeconds)].filter(Boolean).join(' · '),
    detail: 'Name the speaker for each file. Put the files in conversation order.',
  }
}

/** An image may hold a moment photo, a conversation screenshot, or notes. */
export function readImage(
  sizeBytes: number,
  pixels: { width: number; height: number } | null,
  name?: string,
): ReadBack {
  const photo = Boolean(name && isLikelyPhotoName(name))
  if (sizeBytes > IMAGE_LIMIT_BYTES) {
    if (photo && sizeBytes <= PHOTO_MOMENT_LIMIT_BYTES) {
      const size = pixels ? `${pixels.width} × ${pixels.height}` : null
      return {
        source: 'image',
        kinds: ['moment'],
        summary: ['Photo', size].filter((p): p is string => Boolean(p)).join(' · '),
        detail: null,
        durationMinutes: null,
        clockStartSeconds: null,
        speakers: [],
        refusal: null,
      }
    }
    const mb = (sizeBytes / 1024 / 1024).toFixed(0)
    return refused('image', `The image is ${mb} MB, over the 7.5 MB limit. Crop it, or save it as a JPEG.`)
  }
  const size = pixels ? `${pixels.width} × ${pixels.height}` : null
  return {
    source: 'image',
    kinds: photo ? [...PHOTO_KINDS] : [...IMAGE_KINDS],
    summary: [photo ? 'Photo' : 'Image', size].filter((p): p is string => Boolean(p)).join(' · '),
    detail: null,
    durationMinutes: null,
    clockStartSeconds: null,
    speakers: [],
    refusal: null,
  }
}

/** A file sky does not take, in a sentence. */
export function readUnknown(name: string): ReadBack {
  const ext = path.extname(name).toLowerCase() || 'that kind of'
  return refused(
    'text',
    `Sky doesn't take ${ext} files. Drop a PDF, Office or Markdown document, a Zoom transcript (.vtt or .txt), a video recording or .srt, a voice memo, a notetaker's .txt, or an image of a conversation or notes.`,
  )
}
