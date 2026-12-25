import * as path from 'node:path'
import { z } from 'zod'
import { evidenceText, normalizeQuote, recentEvidence, type OpenQuestion } from '#lib/decisionWizard/evidence.ts'
import { ReviewAnswer, reviewCalls } from '#lib/decisionWizard/think.ts'
import { atomicWrite, hash, readOptional } from '#lib/outbox/files.ts'
import { hold } from '../../activity.ts'
import { decisionRevision, type FutureStore, YmdSchema } from './store.ts'
import { type DecisionSuggestion, type DecisionReviewView, FutureError } from './types.ts'
import type { DecisionWizard } from './wizard.ts'

// A damaged cache must not prevent the person from opening Future or saving a decision by hand.
const SavedReview = z.object({
  checked: YmdSchema.nullable(),
  suggestions: z.array(
    ReviewAnswer.shape.calls.element.extend({
      id: z.string().length(64),
      revision: z.string().length(64),
      when: YmdSchema,
      sources: z
        .array(
          z.object({
            file: z.string(),
            day: YmdSchema,
            kind: z.enum(['Journal', 'Meeting', 'Message', 'Chat']),
            quote: z.string().min(8),
          }),
        )
        .min(1)
        .max(3),
    }),
  ),
  /** After "Still deciding", earlier sources cannot bring back the same proposal in different words. */
  dismissed: z.record(z.string(), YmdSchema),
  error: z.string().nullable(),
})

/** A morning check only proposes. The sole write to a decision is the person's explicit save or confirmation. */
export class DecisionReview {
  private readonly file: string
  private running?: Promise<void>
  private readonly state: Promise<z.infer<typeof SavedReview>>

  constructor(
    private readonly store: FutureStore,
    private readonly assess = reviewCalls,
    private readonly wizard?: Pick<DecisionWizard, 'trackedChecks' | 'foundEvidence'>,
  ) {
    this.file = path.join(store.dirs.stateDir, 'decision-review.json')
    this.state = readOptional(this.file)
      .then((text) => (text ? SavedReview.parse(JSON.parse(text)) : null))
      .catch(() => null)
      .then((saved) => saved ?? { checked: null, suggestions: [], dismissed: {}, error: null })
  }

  private open(): OpenQuestion[] {
    const decisions = this.store.notebook()?.decisions
    if (!decisions) throw new FutureError('Sky is still reading your notebook. Try again shortly.', 503)
    return decisions
      .getPending()
      .getAllItems()
      .flatMap(({ doc, path: file }) => {
        if (doc.yamlError || doc.yaml.decided || file.includes('/archived/')) return []
        const name = path.basename(file, '.md')
        return [
          {
            name,
            title: doc.summary || name,
            since: doc.identified?.plainDateTime.plainDate.ymd ?? null,
            context: doc.markdown.split(/^## /m)[0]!.trim().slice(0, 800),
            revision: decisionRevision(doc),
          },
        ]
      })
  }

  async view(): Promise<DecisionReviewView> {
    const { checked, suggestions, error } = await this.state
    const open = this.open()
    return {
      checked,
      checking: !!this.running,
      error,
      suggestions: suggestions.filter((s) => open.some((q) => q.name === s.name && q.revision === s.revision)),
    }
  }

  /** Several tabs can present the same review. Only one check runs per notebook day unless requested. */
  async check(again = false): Promise<void> {
    const state = await this.state
    const today = await this.store.today()
    if (this.running || (!again && state.checked === today.ymd)) return
    const questions = this.open()
    if (!questions.length) return
    const release = hold('checking open decisions')
    state.error = null
    this.running = (async () => {
      const { root, timeDir } = this.store.dirs
      const tracked = await this.wizard?.trackedChecks()
      for (const q of questions) q.checks = tracked?.get(q.name)
      const evidence = await recentEvidence(root, timeDir, today, questions)
      const { calls, findings } = evidence.length
        ? ReviewAnswer.parse(await this.assess(today.ymd, questions, evidence))
        : { calls: [], findings: [] }
      const suggestions: DecisionSuggestion[] = []
      for (const call of calls) {
        const question = questions.find((q) => q.name === call.name)
        if (!question || suggestions.some((s) => s.name === call.name)) continue
        if (
          !YmdSchema.safeParse(call.when).success ||
          call.when > today.ymd ||
          (question.since && call.when < question.since)
        )
          continue
        const sources = call.sources.flatMap(({ source, quote }) => {
          const item = evidence[source]
          if (!item || item.day < call.when || !normalizeQuote(item.text).includes(normalizeQuote(quote))) return []
          return [{ file: item.file, kind: item.kind, day: item.day, quote: normalizeQuote(quote) }]
        })
        if (
          sources.length !== call.sources.length ||
          !sources.some((s) => s.day > (state.dismissed[hash(call.name)] ?? ''))
        )
          continue
        const suggestion = { ...call, sources, revision: question.revision }
        suggestions.push({ ...suggestion, id: hash(JSON.stringify(suggestion)) })
      }
      for (const { name, at, sources } of findings ?? []) {
        // A proposal is tied to this exact record. Don't invalidate it with a concurrent research update.
        if (suggestions.some((s) => s.name === name)) continue
        const check = questions.find((q) => q.name === name)?.checks?.find((item) => item.at === at)
        if (!check) continue
        const verified = sources.flatMap(({ source, quote }) => {
          const item = evidence[source]
          if (
            !item ||
            item.day < check.since ||
            item.day > today.ymd ||
            !normalizeQuote(item.text).includes(normalizeQuote(quote))
          )
            return []
          return [{ file: item.file, kind: item.kind, day: item.day, quote: normalizeQuote(quote) }]
        })
        if (verified.length === sources.length)
          await this.wizard?.foundEvidence(name, at, check.belief, today.ymd, verified)
      }
      Object.assign(state, { suggestions, checked: today.ymd })
      await atomicWrite(this.file, JSON.stringify(state))
    })()
      .catch(() => {
        state.error =
          'Sky couldn’t finish checking your notes. Try again or use Mark as decided to record a call yourself.'
      })
      .finally(() => {
        this.running = undefined
        release()
      })
  }

  private async suggestion(name: string, id: string): Promise<DecisionSuggestion> {
    const suggestion = (await this.view()).suggestions.find((s) => s.name === name && s.id === id)
    if (!suggestion || this.running)
      throw new FutureError('This suggestion changed. Check the latest suggestion in Decisions.', 409)
    return suggestion
  }

  async dismiss(name: string, id: string): Promise<void> {
    const suggestion = await this.suggestion(name, id)
    const state = await this.state
    state.dismissed[hash(name)] = suggestion.sources
      .map((s) => s.day)
      .sort()
      .at(-1)!
    state.suggestions = state.suggestions.filter((s) => s.id !== id)
    await atomicWrite(this.file, JSON.stringify(state))
  }

  async confirm(name: string, id: string) {
    const suggestion = await this.suggestion(name, id)
    for (const source of suggestion.sources) {
      const text = await evidenceText(this.store.dirs.root, source).catch(() => '')
      if (!normalizeQuote(text).includes(source.quote))
        throw new FutureError(
          `The source for “${name}” changed. Check recent notes again or record the decision yourself.`,
          409,
        )
    }
    return suggestion
  }
}
