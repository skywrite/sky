import slugify from '#lib/string/slugify.ts'
import { dueOf } from '#universal/dates/dueOf.ts'
import { PlainDate, PlainDateTime } from '#universal/dates/nbdt/mod.ts'
import type { Batch } from './batches.ts'
import { type Reading, shortIds } from './read.ts'
import { isClosed, type Step, type WaitingItem } from './types.ts'

/** `2026-01-07_0915_Jane-Doe-the-signed-NDA`: when it began and what it is, so an address says what it opens. */
function idFor(at: string, { who, what }: Pick<WaitingItem, 'who' | 'what'>, taken: ReadonlySet<string>): string {
  const slug = slugify(`${who} ${what}`, { preserveCase: true, suggestedWords: 7 }).replace(/^-+|-+$/g, '')
  const base = `${at.slice(0, 10)}_${at.slice(11).replace(':', '')}_${slug || 'Waiting'}`
  let id = base
  for (let again = 2; taken.has(id); again++) id = `${base}-${again}`
  return id
}

const plain = (words: string) =>
  words
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
const shorten = (words: string) => (words.length > 200 ? `${words.slice(0, 200).trimEnd()}…` : words)

/** The model's quote when the message holds it, otherwise the message's own first words. */
function quoteFrom(words: string, quote: string): string {
  const said = quote.trim().replace(/^[“"']+|[”"']+$/g, '')
  const wanted = plain(said)
  if (wanted && plain(words).includes(wanted)) return shorten(said)
  return shorten(
    words
      .split('\n')
      .find((line) => line.trim())
      ?.trim() ?? '',
  )
}

/** A note sent from Sky is read again once the messenger has it. Its step is already there. */
function isKnownNote(step: Step, { steps }: WaitingItem): boolean {
  if (step.by !== null || (step.kind !== 'nudged' && step.kind !== 'asked')) return false
  return steps.some(
    (known) =>
      known.kind === 'nudged' &&
      Math.abs(new PlainDateTime(known.at).until(new PlainDateTime(step.at)).total('minutes')) <= 5,
  )
}

/** What is over within one reading was never waited for. */
const isEnd = (kind: Step['kind']) => kind === 'delivered' || kind === 'dropped'

/** Its own words, where they say who. Otherwise a sentence that always holds. */
const sentenceOr = (line: string, fallback: string) => (line.includes('{who}') ? line : fallback)

/**
 * Puts what the model found into the list. What it points at has to be there: no message, no entry.
 * `seen` is the list the model read; the owner may have changed `items` since, and what they closed stays closed.
 */
export function applyReading(
  { seen, items }: { seen: WaitingItem[]; items: WaitingItem[] },
  { add, change }: Reading,
  batch: Batch,
  isOwner: (name: string) => boolean,
): WaitingItem[] {
  const said = new Map(batch.talks.flatMap(({ fresh }) => fresh).map((each) => [each.ref, each]))
  const stepsOf = (each: Reading['add'][number]['said'], who: string): Step[] =>
    each.flatMap(({ message, kind, quote }) => {
      const from = said.get(message)
      if (!from) return []
      const { line, talk } = from
      const notes = talk.source === 'Meeting'
      const step: Step = {
        kind,
        at: line.at,
        // Notes don't say who spoke, so the step does: only the owner asks, asks again, or lets it go.
        by: (notes ? ['asked', 'nudged', 'dropped'].includes(kind) : line.mine) ? null : who,
        words: quoteFrom(line.words, quote),
        source: talk.source,
        talk: talk.id,
        ...(line.file ? { file: line.file } : {}),
        ...(line.link ? { link: line.link } : {}),
      }
      return [step]
    })

  const byShort = shortIds(seen)
  const next = new Map(items.map((item) => [item.id, item]))
  for (const { id, said: steps, state, weight, line, late, due, check, why } of change) {
    const known = byShort.get(id)
    const item = known && next.get(known.id)
    if (!item || (isClosed(item) && !isClosed(known))) continue
    const fresh = stepsOf(steps, item.who).filter((step) => !isKnownNote(step, item))
    // Closing something takes a message that says so, or a reason the page can show.
    const closes = isClosed({ state })
    if (closes && fresh.length === 0 && !why) continue
    const { why: _, ...rest } = item
    next.set(item.id, {
      ...rest,
      state,
      // A question for the owner ends the rest they gave it.
      hold: state === 'stuck' && fresh.length > 0 ? null : item.hold,
      weight,
      line: sentenceOr(line, item.line),
      late: sentenceOr(late, item.late),
      due: dueOf(due),
      check: dueOf(due) ? null : (dueOf(check)?.slice(0, 10) ?? item.check),
      steps: [...item.steps, ...fresh],
      ...(closes && fresh.length === 0 ? { why: why! } : {}),
    })
  }

  const taken = new Set(items.map(({ id }) => id))
  for (const { who, what, state, weight, line, late, due, check, said: found } of add) {
    const steps = stepsOf(found, who)
    const [first] = steps
    if (!first || isOwner(who) || isEnd(steps.at(-1)!.kind)) continue
    const same = [...next.values()].some(
      (item) =>
        !isClosed(item) && item.who === who && item.steps[0]!.at === first.at && plain(item.what) === plain(what),
    )
    if (same) continue
    const id = idFor(first.at, { who, what }, taken)
    taken.add(id)
    next.set(id, {
      id,
      who,
      what,
      line: sentenceOr(line, `{who} owes you ${what}.`),
      late: sentenceOr(late, `{who} hasn’t sent ${what}.`),
      state,
      weight,
      due: dueOf(due),
      check: dueOf(due) ? null : (dueOf(check)?.slice(0, 10) ?? new PlainDate(first.at.slice(0, 10)).addDays(7).ymd),
      hold: null,
      steps,
    })
  }
  return [...next.values()]
}
