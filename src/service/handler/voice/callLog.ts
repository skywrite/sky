/**
 * A durable record of every voice call, one JSON line per event, so voice can be improved from what really
 * happened: what Sky knew going in, what each round of prepared answers guessed and found, what the user asked
 * next and whether a prepared answer covered it, what Sky looked up, and how long answers took.
 *
 * Inspect with: tail -50 <userDataDir>/logs/voice-calls.jsonl | jq
 *
 * Every event has `ts`, `type`, `call`, the call's `chat` once known, and `t`, milliseconds since the call
 * started on the service's clock:
 * - start: the speaking model's instructions (its page included), opening, model, voice, heads-up and tools
 * - note: each note the service sent the speaking model (`kind`, `text`)
 * - tool: each tool the backend ran: name, arguments, delegation, milliseconds, result size, failure
 * - exchange: each answer Sky finished: the question, the answer, how long Sky took to make a first sound and to
 *   start its last turn (Live's audio clock), what was looked up since the last exchange, and the prepared
 *   question nearest to the one asked
 * - followups: each round of prepared answers in full (guesses, searches, answers, timings, delivery), or why
 *   none ran
 * - research: background research starting, then stopped, timed out, delivered, filed or not filed
 * - end: why the call ended, and its counts
 */
import { appendFile, mkdir } from 'node:fs/promises'
import * as path from 'node:path'
import { DIR_USER_DATA } from '#config'
import { ZonedDateTime } from '#universal/dates/nbdt/mod.ts'
import type { SpokenTurn } from '../chat/voiceTranscript.ts'
import type { VoiceNote } from './liveBackend.ts'

export const VOICE_CALL_LOG_PATH = path.join(DIR_USER_DATA, 'logs', 'voice-calls.jsonl')

export interface VoiceCallEvent {
  type: string
  call: string
  chat?: string
  [field: string]: unknown
}

/** Append one event. Never throws: the log must not break the call it records. */
export async function logVoiceCall(event: VoiceCallEvent, file = VOICE_CALL_LOG_PATH): Promise<void> {
  try {
    await mkdir(path.dirname(file), { recursive: true })
    await appendFile(file, `${JSON.stringify({ ts: ZonedDateTime.now().toString(), ...event })}\n`, 'utf8')
  } catch {
    // A broken log file must never take down a call
  }
}

/** The words of a question worth matching on: letters and digits, three or more at a time. */
export function questionWords(text: string): string[] {
  return text.toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) ?? []
}

/** A turn's time on Live's audio clock, when the browser sent one. */
function timeOf(turn: SpokenTurn, key: 'startMs' | 'endMs'): number | undefined {
  const value = (turn as unknown as Record<string, unknown>)[key]
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

export interface Exchange {
  question: string
  /** Every turn Sky took after the question, an acknowledgement included */
  answer: string
  /** From the end of the question to Sky's first sound */
  firstSoundMs?: number
  /** From the end of the question to the start of Sky's last turn: the answer itself, after any acknowledgement */
  answerMs?: number
}

/** The newest exchange: the user's last question before Sky's last turn, and Sky's turns after it. Pure. */
export function exchangeOf(turns: readonly SpokenTurn[]): Exchange | undefined {
  const last = turns.findLastIndex((turn) => turn.who === 'sky' && turn.text.trim())
  if (last < 0) return undefined
  const asked = turns.slice(0, last).findLastIndex((turn) => turn.who === 'you' && turn.text.trim())
  if (asked < 0) return undefined
  const question = turns[asked]!
  const replies = turns.slice(asked + 1, last + 1).filter((turn) => turn.who === 'sky' && turn.text.trim())
  const end = timeOf(question, 'endMs')
  const first = timeOf(replies[0]!, 'startMs')
  const final = timeOf(replies.at(-1)!, 'startMs')
  return {
    question: question.text.trim(),
    answer: replies.map((turn) => turn.text.trim()).join(' '),
    ...(end !== undefined && first !== undefined ? { firstSoundMs: Math.round(first - end) } : {}),
    ...(end !== undefined && final !== undefined ? { answerMs: Math.round(final - end) } : {}),
  }
}

/** The prepared question nearest to the one asked, scored by the share of the shorter one's words they share. Pure. */
export function matchPrepared(
  asked: string,
  prepared: readonly string[],
): { question: string; score: number } | undefined {
  const words = new Set(questionWords(asked))
  let best: { question: string; score: number } | undefined
  for (const question of prepared) {
    const theirs = new Set(questionWords(question))
    const shorter = Math.min(words.size, theirs.size)
    if (!shorter) continue
    const shared = [...theirs].filter((word) => words.has(word)).length
    const score = Math.round((shared / shorter) * 100) / 100
    if (!best || score > best.score) best = { question, score }
  }
  return best
}

/** What a note says, whatever its kind. */
export function noteText(note: VoiceNote): string {
  if (note.type !== 'response.item.create') return note.content
  const content = (note.item as { content?: unknown }).content
  if (!Array.isArray(content)) return JSON.stringify(note.item)
  return content.map((part: { text?: unknown }) => (typeof part.text === 'string' ? part.text : '')).join('\n')
}
