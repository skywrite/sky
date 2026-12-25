import { z } from 'zod'
import type { DecidingAnswers } from '#lib/decisionWizard/answers.ts'
import { stepFor } from '#lib/decisionWizard/flow.ts'
import {
  CHECK_KINDS,
  RELEVANCE,
  checkKind,
  decisionFacts,
  deferred,
  eligible,
  relevanceQuestion,
  selected,
  type Question,
  type Inquiry,
} from '#lib/decisionWizard/guidance.ts'
import { BANDS, type DecidingPlan } from '#lib/decisionWizard/plan.ts'
import type { WizardSession, WizardView } from '#lib/decisionWizard/session.ts'
import { epochMillisecondsNow } from '#universal/dates/nbdt/mod.ts'
import { YmdSchema } from './store.ts'
import { FutureError } from './types.ts'

const text = z.string().max(2000)
const index = z.number().int().nonnegative()
const inquiry = z.object({
  fromPlan: z.boolean().optional(),
  kind: z.enum(CHECK_KINDS).optional(),
  belief: text.trim().min(1, 'Write down the assumption you want to test.'),
  option: index.nullable(),
  impact: text.trim(),
})
export const WorkInput = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('frontier') }),
  z.object({ kind: z.literal('recheck'), at: index }),
  z.object({ kind: z.literal('investigate'), inquiry: inquiry.optional() }),
  z.object({ kind: z.literal('manual'), inquiry }),
])

export function ownQuestion(input: Inquiry): Question {
  return {
    belief: input.belief,
    option: input.option,
    impact: input.impact,
    kind: input.kind ?? 'verification',
    mine: !input.fromPlan,
    probability: null,
    basis: '',
    finding: '',
    sources: [],
    question: 'What evidence would confirm or rule this out?',
    suggestions: [],
  }
}

const indices = z.array(index).max(100)
const band = index.max(4)
const records = <T extends z.ZodType>(value: T) => z.record(z.string().regex(/^\d+$/), value)
const answersSchema = z
  .object({
    frame: index,
    wants: indices,
    options: indices,
    top: index,
    instinct: index.nullable(),
    sealed: z.boolean(),
    by: YmdSchema.or(z.literal('')),
    urgency: text,
    reversibility: text,
    consequences: text,
    sacrifice: text,
    odds: records(band),
    oddsNote: records(text),
    feels: z.record(z.string(), z.enum(['like', 'mixed', 'dislike'])),
    effects: z.record(z.string(), z.enum(['helps', 'costs', 'none'])),
    call: index,
    final: z.enum(['keep', 'switch']),
    firstStep: records(
      z
        .string()
        .max(500)
        .regex(/^[^\r\n]+$/)
        .nullable(),
    ),
    ownFirst: records(z.array(text)),
    expect: records(text),
    reason: text,
    wrong: records(z.array(text).max(30)),
    rules: records(z.array(text).max(30)),
    sure: band,
    force: z.boolean(),
    look: z.array(YmdSchema).max(5),
    decidedAt: z.string().regex(/^\d{4}-\d{2}-\d{2} (?:[01]\d|2[0-3]):[0-5]\d$/),
    checks: records(
      z.object({
        kind: z.enum(CHECK_KINDS).optional(),
        relevance: z.enum(RELEVANCE).optional(),
        followUp: text.optional(),
        estimates: z
          .array(z.object({ probability: z.union([index.max(100), z.enum(BANDS), z.null()]), why: text }))
          .max(50),
        result: z.enum(['confirmed', 'refuted', 'open']).optional(),
        evidence: text.optional(),
        exclude: z.boolean().optional(),
      }),
    ),
  })
  .partial()

/** Keep the sealed instinct and the independent answer on the server until the decision is recorded. */
export function visibleAnswers(answers: DecidingAnswers): DecidingAnswers {
  const { beforeAssessment: _snapshot, ...visible } = answers
  if (visible.sealed) delete visible.instinct
  return visible
}

export function visibleRun(session: WizardSession): WizardView {
  const view: WizardView = { ...session }
  if (session.plan?.kind === 'deciding' && session.plan.guide) {
    const answers = session.answers as DecidingAnswers
    view.answers = visibleAnswers(answers)
    if (session.step) view.step = stepFor(session.plan, answers, session.step)
  }
  const job = session.work ?? session.adding
  const start = session.status === 'thinking' ? session.since : job && !job.error ? job.since : null
  if (start != null) view.elapsedMs = Math.max(0, epochMillisecondsNow() - start)
  return view
}

export function clearAssessment(plan: DecidingPlan, answers: DecidingAnswers) {
  if (plan.guide?.assessment) {
    // A legacy run may have displayed advice before we started keeping this answer.
    if (answers.beforeAssessment === undefined) answers.beforeAssessment = null
    delete plan.guide.assessment
  }
  delete answers.final
}

export function guideProgress(
  plan: DecidingPlan,
  previous: DecidingAnswers,
  input: unknown,
  step: string | null,
): DecidingAnswers {
  const answers = answersSchema.parse(input) as DecidingAnswers
  if (answers.by === '') delete answers.by
  if (
    answers.wants?.some((n) => !plan.wants[n]) ||
    answers.options?.some((n) => !plan.options[n]) ||
    (answers.frame !== undefined && !plan.frames[answers.frame]) ||
    (answers.call !== undefined && !plan.options[answers.call]) ||
    (answers.instinct != null && !plan.options[answers.instinct]) ||
    Object.keys(answers.checks ?? {}).some((key) => !plan.guide?.questions[+key])
  )
    throw new FutureError('These answers no longer match the decision. Reload to see the latest options.', 409)
  if (previous.beforeAssessment !== undefined) answers.beforeAssessment = previous.beforeAssessment
  if (previous.sealed) {
    answers.instinct = previous.instinct
    answers.sealed = true
  } else if (
    answers.sealed &&
    (answers.instinct === undefined ||
      (answers.instinct !== null && !selected(plan, answers).includes(answers.instinct)))
  ) {
    throw new FutureError('Pick a first instinct or choose “I’m unsure”.')
  }
  for (const [at, check] of Object.entries(previous.checks ?? {})) {
    const edits = answers.checks?.[+at]?.estimates ?? []
    if (check.estimates.some((e, n) => edits[n]?.probability !== e.probability || edits[n]?.why !== e.why))
      throw new FutureError('The earlier estimates changed. Reload the decision to keep its history.', 409)
  }
  for (const [at, check] of Object.entries(answers.checks ?? {})) {
    const q = plan.guide!.questions[+at]!
    if (check.relevance && !relevanceQuestion(q, check))
      throw new FutureError('This check has no question about timing or relevance. Reload the decision.', 409)
    if (check.estimates.length && checkKind(q, check) !== 'prediction')
      throw new FutureError('Only predictions take probability estimates. Save the evidence for this check instead.')
    if (deferred(check) || check.result !== 'refuted') delete check.exclude
  }
  if (JSON.stringify(decisionFacts(plan, previous)) !== JSON.stringify(decisionFacts(plan, answers)))
    clearAssessment(plan, answers)
  if (answers.call !== undefined && !eligible(plan, answers).includes(answers.call)) delete answers.call
  if (!plan.guide?.assessment || answers.call === undefined || (step === 'call' && answers.call !== previous.call))
    delete answers.final
  return answers
}
