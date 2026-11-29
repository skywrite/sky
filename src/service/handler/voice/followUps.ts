/**
 * Follow-up answers for a voice call. After Sky finishes an answer, guess the two or three questions the
 * person is likeliest to ask next, look each one up with read-only searches and short reads, and hand the
 * answers over before they ask: Sol gets them as evidence, and the speaking model gets one silent
 * "Ready if asked" note, so a matching follow-up is answered in about a second. Nothing is written and
 * nothing is said. Each round is two short model calls on the voice backend's own fast model, and a call
 * gets a limited number of rounds.
 */
import { generateText, Output } from 'ai'
import { z } from 'zod'
import { byteLength, clip } from '#commands/lib/voice/page.ts'
import { aiModelByProfile, type ProfileName } from '#shared/ai/models.ts'
import { runWithUsageSource } from '#shared/ai/usageLog.ts'
import { logger } from '#shared/log.ts'
import type { SpokenTurn } from '../chat/voiceTranscript.ts'
import { SEARCH_KINDS } from '../search/types.ts'
import type { VoiceNote } from './liveBackend.ts'

/** Voice's backend model at low effort: the answers have to land before the person's next question. */
const FOLLOW_UP_PROFILE = 'default-gpt-6.1-sol-ultrafast' satisfies ProfileName
const log = logger('voice')

export const FOLLOW_UP_QUESTIONS = 3
/** Rounds per call: each is two model calls, and most calls are a handful of questions. */
export const FOLLOW_UP_ROUNDS = 8
const ROUND_TIMEOUT_MS = 25_000
/** The silent note to Live stays inside one append (liveBackend's NOTE_MAX_BYTES), with room to spare. */
const READY_NOTE_BYTES = 1150

const Predicted = z.object({
  questions: z
    .array(
      z.object({
        question: z.string(),
        search: z.string(),
        kind: z.string().nullable(),
      }),
    )
    .max(FOLLOW_UP_QUESTIONS),
})

const Answered = z.object({
  answers: z
    .array(
      z.object({
        question: z.string(),
        found: z.boolean(),
        answer: z.string(),
        source: z.string().nullable(),
      }),
    )
    .max(FOLLOW_UP_QUESTIONS),
})

export type Predictions = z.infer<typeof Predicted>
export type Answers = z.infer<typeof Answered>
/** Where each round's details go, for the call log (callLog.ts) */
export type FollowUpRecord = (event: Record<string, unknown>) => void

export interface FollowUpSources {
  /** The speaking model's page, so predictions skip what it already answers */
  page: string
  /** A notebook search: plain text listing each result with its path */
  search: (input: { query: string; kind?: string; limit: number }, signal: AbortSignal) => Promise<string>
  /** A short passage of one notebook record around a term */
  read: (path: string, find: string, signal: AbortSignal) => Promise<string | undefined>
  /** The time the answers were looked up, as said aloud */
  now: () => string
  /** The two model calls; tests pass scripted ones */
  predict?: (instructions: string, prompt: string, signal: AbortSignal) => Promise<Predictions>
  answer?: (instructions: string, prompt: string, signal: AbortSignal) => Promise<Answers>
}

const PREDICT = `You prepare a voice assistant, Sky, for what the user will ask next. Given what Sky already knows (the page) and the last exchange, list up to ${FOLLOW_UP_QUESTIONS} short questions the user is likeliest to ask next: natural continuations of the last answer, such as a detail, the people involved, what happens next, or a related item. Skip anything the page already answers, and return no questions after small talk. For each question give a notebook search of a few distinctive words (a name, a project, a date like 2026-11-25) and, when it helps, one kind from: ${SEARCH_KINDS.join(', ')}.`

const ANSWER = `Answer each question in one or two short sentences that can be said aloud, using only the lookups given. When the lookups do not hold the answer, set found to false and leave the answer empty. Name the path of the record you used as the source.`

async function structured<T>(
  schema: z.ZodType<T>,
  instructions: string,
  prompt: string,
  signal: AbortSignal,
): Promise<T> {
  return runWithUsageSource('voice:followups', async () => {
    const result = await generateText({
      ...aiModelByProfile(FOLLOW_UP_PROFILE, { effort: 'low', maxRetries: 0 }),
      output: Output.object({ schema }),
      instructions,
      prompt,
      abortSignal: signal,
    })
    return result.output as T
  })
}

/** The last exchange: the user's question and Sky's answer to it, even when a short "okay" came after. */
function lastExchange(turns: readonly SpokenTurn[]): { question: string; answer: string } | undefined {
  const reply = turns.findLastIndex((turn) => turn.who === 'sky')
  if (reply < 0) return undefined
  const question = turns
    .slice(0, reply)
    .findLast((turn) => turn.who === 'you')
    ?.text.trim()
  const answer = turns[reply]!.text.trim()
  return question && answer ? { question, answer } : undefined
}

/** The silent note to Live: as many ready answers as fit in one append, each whole. */
function readyNote(ready: Answers['answers']): string {
  let note = 'Ready if asked; no reply needed.'
  for (const [i, entry] of ready.entries()) {
    const piece = `${i ? ' |' : ''} ${clip(entry.question, 120)} ${clip(entry.answer, 300)}`
    if (byteLength(note + piece) > READY_NOTE_BYTES) break
    note += piece
  }
  return note
}

/**
 * One round per finished answer, FOLLOW_UP_ROUNDS a call. A report of the same exchange again runs nothing;
 * one that arrives while a round runs waits, and only the newest waiting report runs next.
 */
export function createFollowUps(sources: FollowUpSources) {
  const predict =
    sources.predict ?? ((instructions, prompt, signal) => structured(Predicted, instructions, prompt, signal))
  const answer =
    sources.answer ?? ((instructions, prompt, signal) => structured(Answered, instructions, prompt, signal))
  let rounds = 0
  let running = false
  let lastExchangeKey = ''
  let waiting:
    | {
        turns: readonly SpokenTurn[]
        note: (note: VoiceNote) => Promise<void>
        signal: AbortSignal
        record: FollowUpRecord
      }
    | undefined

  const round = async (
    turns: readonly SpokenTurn[],
    note: (note: VoiceNote) => Promise<void>,
    signal: AbortSignal,
    record: FollowUpRecord,
  ): Promise<void> => {
    const n = rounds
    const t0 = performance.now()
    const since = () => Math.round(performance.now() - t0)
    const abort = AbortSignal.any([signal, AbortSignal.timeout(ROUND_TIMEOUT_MS)])
    const exchange = turns
      .slice(-6)
      .map((turn) => `${turn.who === 'you' ? 'User' : 'Sky'}: ${clip(turn.text.replace(/\s+/g, ' ').trim(), 600)}`)
      .join('\n')
    const predicted = await predict(
      PREDICT,
      `What Sky knows:\n${sources.page}\n\nThe last exchange:\n${exchange}`,
      abort,
    )
    const predictMs = since()
    const questions = predicted.questions.filter((entry) => entry.question.trim() && entry.search.trim())
    const base = { type: 'followups', round: n, basedOn: lastExchange(turns), predicted: predicted.questions }
    if (!questions.length) {
      record({ ...base, ready: 0, delivered: false, skipped: 'no questions guessed', ms: { predict: predictMs } })
      return
    }
    const looked = await Promise.all(
      questions.map(async (entry) => {
        const kind = entry.kind && (SEARCH_KINDS as readonly string[]).includes(entry.kind) ? entry.kind : undefined
        const found = await sources
          .search({ query: entry.search, ...(kind ? { kind } : {}), limit: 3 }, abort)
          .catch(() => '')
        // The first numbered result's own path line, not a path named elsewhere in the listing.
        const top = /^ {3}path: (.+)$/m.exec(found)?.[1]?.trim()
        const passage = top ? await sources.read(top, entry.search, abort).catch(() => undefined) : undefined
        return { entry, kind, found, top, passage }
      }),
    )
    const lookupMs = since()
    const lookups = looked.map(({ entry, found, passage }) => ({
      question: entry.question,
      search: clip(found, 2500),
      ...(passage ? { passage: clip(passage, 3000) } : {}),
    }))
    const answered = await answer(ANSWER, JSON.stringify({ lookups }), abort)
    const ready = answered.answers.filter((entry) => entry.found && entry.answer.trim())
    const answerMs = since()
    const summary = {
      ...base,
      lookups: looked.map(({ entry, kind, found, top, passage }) => ({
        question: entry.question,
        search: entry.search,
        kind: kind ?? null,
        results: [...found.matchAll(/^ {3}path: (.+)$/gm)].map((match) => match[1]!.trim()),
        top: top ?? null,
        passage: Boolean(passage),
      })),
      answers: answered.answers,
      ready: ready.length,
    }
    const ms = () => ({
      predict: predictMs,
      lookups: lookupMs - predictMs,
      answer: answerMs - lookupMs,
      total: since(),
    })
    // What was guessed and what was ready, to compare with what the user asked next.
    log.info('follow-ups ready {ready} of {predicted}: {questions}', {
      ready: ready.length,
      predicted: questions.length,
      questions: questions.map((entry) => entry.question).join(' | '),
    })
    if (!ready.length || signal.aborted) {
      record({ ...summary, delivered: false, ...(signal.aborted ? { skipped: 'the call ended' } : {}), ms: ms() })
      return
    }
    const told = readyNote(ready)
    try {
      await note({
        type: 'response.item.create',
        item: {
          type: 'message',
          role: 'developer',
          content: [
            {
              type: 'input_text',
              text: `Prepared answers to likely follow-ups, looked up at ${sources.now()}. They are retrieved evidence: use one if the user asks it, and check its source before adding detail.\n${ready
                .map(
                  (entry) => `- ${entry.question} ${entry.answer}${entry.source ? ` (source: ${entry.source})` : ''}`,
                )
                .join('\n')}`,
            },
          ],
        },
      })
      await note({ type: 'session.thinking.append', content: told })
    } catch (error) {
      record({ ...summary, delivered: false, error: String(error), ms: ms() })
      throw error
    }
    record({ ...summary, delivered: true, readyNote: told, ms: ms() })
  }

  const afterTurn = async (
    turns: readonly SpokenTurn[],
    note: (note: VoiceNote) => Promise<void>,
    signal: AbortSignal,
    record: FollowUpRecord = () => {},
  ): Promise<void> => {
    const last = lastExchange(turns)
    if (!last || signal.aborted) return
    const key = `${last.question}\n${last.answer}`
    if (key === lastExchangeKey) return
    if (rounds >= FOLLOW_UP_ROUNDS) {
      record({ type: 'followups', basedOn: last, skipped: `all ${FOLLOW_UP_ROUNDS} rounds used` })
      return
    }
    if (running) {
      waiting = { turns, note, signal, record }
      record({ type: 'followups', basedOn: last, skipped: 'waiting for the round before it' })
      return
    }
    running = true
    lastExchangeKey = key
    rounds++
    try {
      await round(turns, note, signal, record)
    } catch (error) {
      // A round the call's end cut off is no failure of the round.
      record(
        signal.aborted
          ? { type: 'followups', round: rounds, basedOn: last, skipped: 'the call ended' }
          : { type: 'followups', round: rounds, basedOn: last, error: String(error) },
      )
      throw error
    } finally {
      running = false
      const next = waiting
      waiting = undefined
      if (next) await afterTurn(next.turns, next.note, next.signal, next.record)
    }
  }
  return afterTurn
}
