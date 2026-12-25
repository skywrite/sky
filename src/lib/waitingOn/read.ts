import { generateText, Output } from 'ai'
import { z } from 'zod'
import { aiModelForTask, type ResolvedModel } from '#shared/ai/models.ts'
import { readPromptFile } from '#shared/prompts/load.ts'
import { renderPromptFile } from '#shared/prompts/mod.ts'
import { PlainDate } from '#universal/dates/nbdt/mod.ts'
import { weekdayName } from '#universal/dates/whenLabel/mod.ts'
import type { Batch } from './batches.ts'
import { isClosed, lastStep, STEP_KINDS, WAITING_STATES, type WaitingItem, WEIGHTS } from './types.ts'

const PROMPT = new URL('./prompts/waiting-on.prompt.md', import.meta.url).pathname
const PATIENCE_MS = 600_000
/** What was closed this recently is shown to the model, so an echo of it is not added again. */
const RECENT_DAYS = 14
/** Enough of an earlier message to know what a new one is about */
const EARLIER_CHARS = 300

const Sentence = z.string().trim().min(1).max(220)
const Thing = z.object({
  line: Sentence,
  late: Sentence,
  weight: z.enum(WEIGHTS),
  due: z.string().nullable(),
  check: z.string().nullable(),
  said: z
    .array(
      z.object({
        message: z.string(),
        kind: z.enum(STEP_KINDS).exclude(['back']),
        quote: z.string(),
      }),
    )
    .max(8),
})
const Reading = z.object({
  add: z.array(
    Thing.extend({
      who: z.string().trim().min(1).max(120),
      what: z.string().trim().min(1).max(120),
      state: z.enum(['open', 'stuck']),
    }),
  ),
  change: z.array(Thing.extend({ id: z.string(), state: z.enum(WAITING_STATES), why: z.string().nullable() })),
})
export type Reading = z.infer<typeof Reading>

export interface ReadingInput {
  owner: string
  /** The owner's own words on what belongs on the list, from the automation */
  rules: string
  now: string
  items: WaitingItem[]
  batch: Batch
  /** Newer messages follow in the next batch */
  more: boolean
}
export type ReadBatch = (input: ReadingInput, signal?: AbortSignal) => Promise<Reading>

const spoken = (at: string) => `${weekdayName(at.slice(0, 10)).slice(0, 3)} ${at}`

/** The names the model knows the list's things by: `w1` for the first, and so on. */
export const shortIds = (items: WaitingItem[]): Map<string, WaitingItem> =>
  new Map(items.map((item, at) => [`w${at + 1}`, item]))

export function evidenceOf({ now, items, batch, more }: Omit<ReadingInput, 'owner' | 'rules'>) {
  const since = new PlainDate(now.slice(0, 10)).addDays(-RECENT_DAYS).ymd
  const listed = [...shortIds(items)].flatMap(([id, item]) => {
    const { who, what, state, weight, due, check, steps, why } = item
    if (isClosed(item) && lastStep(item).at < since) return []
    // How it began and where it stands. What came in between has done its part.
    const telling = steps.length > 3 ? [steps[0]!, ...steps.slice(-2)] : steps
    const said = telling.map(({ kind, at, by, words }) => `${kind} ${spoken(at)}, ${by ?? 'the owner'}: ${words ?? ''}`)
    return [{ id, who, what, state, weight, due, check, said, ...(why ? { why } : {}) }]
  })
  const from = (line: { mine: boolean; who: string }) => (line.mine ? 'the owner' : line.who)
  return {
    now: spoken(now),
    ...(more ? { note: 'These messages are not the latest. What came after them follows next time.' } : {}),
    list: listed,
    conversations: batch.talks.flatMap(({ talk, earlier, fresh }) =>
      talk.source === 'Meeting'
        ? []
        : [
            {
              in: `${talk.source}, ${talk.about}`,
              earlier: earlier.map((line) => `${spoken(line.at)} ${from(line)}: ${line.words.slice(0, EARLIER_CHARS)}`),
              new: fresh.map(({ ref, line }) => ({
                message: ref,
                at: spoken(line.at),
                from: from(line),
                text: line.words,
              })),
            },
          ],
    ),
    meetings: batch.talks.flatMap(({ talk, fresh }) =>
      talk.source === 'Meeting'
        ? fresh.map(({ ref, line }) => ({ message: ref, at: spoken(line.at), who: talk.about, notes: line.words }))
        : [],
    ),
  }
}

export const createReader =
  (model: () => ResolvedModel = () => aiModelForTask('waiting-on')): ReadBatch =>
  async ({ owner, rules, ...input }, signal) => {
    const prompt = renderPromptFile(await readPromptFile(PROMPT), PROMPT, { waiting: { owner, rules } })
    const patience = AbortSignal.timeout(PATIENCE_MS)
    const result = await generateText({
      ...model(),
      output: Output.object({ schema: Reading }),
      instructions: prompt.output,
      prompt: JSON.stringify(evidenceOf(input)),
      abortSignal: signal ? AbortSignal.any([signal, patience]) : patience,
    })
    return result.output
  }
