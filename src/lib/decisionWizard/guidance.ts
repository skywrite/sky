import type { DecidingAnswers } from './answers.ts'
import type { Passage } from './evidence.ts'
import { BANDS, type DecidingPlan } from './plan.ts'

export type ResearchSource = Omit<Passage, 'text'> & { quote: string }

export interface Question {
  /** Older investigations only stored a belief and one combined analysis. */
  kind?: CheckKind
  relevance?: string | null
  nextStep?: string
  belief: string
  option: number | null
  impact: string
  mine: boolean
  /** An independent estimate, before the person sees the evidence. Null means insufficient information. */
  probability: number | null
  basis: string
  finding: string
  sources: ResearchSource[]
  /** Follow-ups are server-owned. Checking a to-do never confirms the belief. */
  todo?: { day: string; task: string; completed?: string; review?: boolean }
  research?: { day: string; added: number; unread: number }
  question: string
  suggestions: string[]
}

export interface Estimate {
  probability: number | (typeof BANDS)[number] | null
  why: string
}

export interface Check {
  relevance?: Relevance
  kind?: CheckKind
  followUp?: string
  estimates: Estimate[]
  result?: 'confirmed' | 'refuted' | 'open'
  evidence?: string
  exclude?: boolean
}

export interface Assessment {
  pick: number
  why: string
  risk: string
  reconsider: string
  firstStep: string
}

export interface Guidance {
  format: 'binary' | 'selection'
  sacrifices: string[]
  questions: Question[]
  assessment?: Assessment
}

export interface Inquiry {
  /** Set by the service only, for a check against an existing question. */
  recheck?: boolean
  /** Existing suggestion from the framing plan, not a belief supplied by the person. */
  fromPlan?: boolean
  kind?: CheckKind
  belief: string
  option: number | null
  impact: string
}

export const CHECK_KINDS = ['fact', 'verification', 'prediction'] as const
export type CheckKind = (typeof CHECK_KINDS)[number]
/** Generated prose occasionally repeats the numeric ids used in the model request. */
export function nameOptions(text: string, title: (at: number) => string | undefined) {
  const name = (key: string) => {
    const value = title(Number(key))
    return value ? `“${value}”` : 'that alternative'
  }
  return text.replace(/\boptions?\s*#?(\d+)\b(?:\s+(and|or)\s+(\d+)\b)?/gi, (_, first, join, second) =>
    join ? `${name(first)} ${join} ${name(second)}` : name(first),
  )
}
export const CHECK_LABEL = {
  fact: 'Check a fact',
  verification: 'Needs confirmation',
  prediction: 'Make a prediction',
}
export const RELEVANCE = ['decision', 'execution', 'none', 'unsure'] as const
export type Relevance = (typeof RELEVANCE)[number]
export const RELEVANCE_LABEL = {
  decision: 'I might decide differently',
  execution: 'Only the timing or how I do it would change',
  none: 'I’d do the same thing either way',
  unsure: 'I’m not sure yet',
}

export const checkKind = (q: Question, check?: Check): CheckKind =>
  check?.kind ?? q.kind ?? (check?.estimates.length ? 'prediction' : 'verification')

export const deferred = (check?: Check) => check?.relevance === 'execution' || check?.relevance === 'none'

export const hasTimingConstraint = (q: Question) => /\b(deadline|timing|on or before)\b/i.test(q.belief)

export const OPEN_RELEVANCE = 'Would knowing the answer change your decision?'

/** An older, unanswered check may bundle several claims. Establish its relevance before asking for evidence. */
export function relevanceQuestion(q: Question, check?: Check) {
  if (q.kind || q.mine || (check?.estimates.length && !check.relevance && !check.kind))
    return q.relevance ?? (check?.relevance ? OPEN_RELEVANCE : undefined)
  return hasTimingConstraint(q)
    ? 'If timing weren’t a factor, what would change about your decision?'
    : 'What would change if this assumption turned out to be wrong?'
}

export const needsRelevance = (q: Question, check?: Check) => !!relevanceQuestion(q, check) && !check?.relevance
export const needsEstimate = (q: Question, check?: Check) =>
  !needsRelevance(q, check) && !deferred(check) && checkKind(q, check) === 'prediction' && !check?.estimates.length

export function checkReady(q: Question, check?: Check) {
  if (!check || needsRelevance(q, check) || needsEstimate(q, check)) return false
  return deferred(check) || check.result === 'open' || (!!check.result && !!check.evidence?.trim())
}

export function checkStatus(check?: Check) {
  if (check?.relevance === 'execution') return 'For implementation'
  if (check?.relevance === 'none') return 'Doesn’t affect the decision'
  return check?.result === 'confirmed' ? 'Confirmed' : check?.result === 'refuted' ? 'Ruled out' : 'Still open'
}

export function followUp(q: Question, check?: Check) {
  if (check?.relevance === 'none' || (check?.relevance !== 'execution' && check?.result && check.result !== 'open'))
    return undefined
  return (check?.followUp ?? q.nextStep)?.trim() || undefined
}

export const estimateLabel = (probability: Estimate['probability']): string =>
  probability === null ? 'Unsure' : typeof probability === 'number' ? `${probability}%` : probability

export const excluded = (plan: DecidingPlan, answers: DecidingAnswers, option: number): boolean =>
  !!plan.guide?.questions.some(
    (question, index) =>
      question.option === option &&
      !deferred(answers.checks?.[index]) &&
      answers.checks?.[index]?.result === 'refuted' &&
      answers.checks[index]?.exclude,
  )

export const selected = (plan: DecidingPlan, answers: DecidingAnswers): number[] =>
  plan.options.flatMap((_, at) => (!answers.options || answers.options.includes(at) ? [at] : []))

export const eligible = (plan: DecidingPlan, answers: DecidingAnswers): number[] =>
  selected(plan, answers).filter((at) => !excluded(plan, answers, at))

/** Explicit allowlist. Neither model sees a first instinct, a provisional call, a previous ranking or a final pick. */
export function decisionFacts(plan: DecidingPlan, answers: DecidingAnswers) {
  const options = selected(plan, answers)
  const wants = (answers.wants ?? []).filter((at) => plan.wants[at])
  return {
    question: plan.frames[answers.frame ?? plan.frame]?.title,
    context: plan.context,
    priorities: wants.map((at) => ({ ...plan.wants[at], first: at === answers.top || wants.length === 1 })),
    sacrifice: answers.sacrifice,
    deadline: answers.by,
    urgency: answers.urgency,
    reversibility: answers.reversibility,
    consequences: answers.consequences,
    options: options.map((id) => {
      const option = plan.options[id]!
      return {
        id,
        title: option.title,
        description: option.why,
        undo: option.undo,
        breaks: option.breaks,
        eligible: !excluded(plan, answers, id),
        outcomes: option.outcomes.map(({ text, feel }, n) => ({ text, feel: answers.feels?.[`${id}.${n}`] ?? feel })),
        effects: wants.map((w) => ({
          priority: plan.wants[w]?.title,
          effect: answers.effects?.[`${w}.${id}`] ?? option.effects[w],
        })),
        dependencies: option.hinges.map(({ belief, cost }) => ({ belief, cost })),
        firstOutcomeEstimate: answers.odds?.[id] === undefined ? undefined : BANDS[answers.odds[id]],
        context: answers.oddsNote?.[id],
      }
    }),
    assumptions: (plan.guide?.questions ?? []).map((q, at) => {
      const checked = answers.checks?.[at]
      return {
        kind: checkKind(q, checked),
        relevanceQuestion: relevanceQuestion(q, checked),
        relevance: checked?.relevance,
        nextStep: followUp(q, checked),
        belief: q.belief,
        option: q.option,
        impact: q.kind || q.mine ? q.impact : undefined,
        source: q.mine ? 'person' : 'Sky',
        question: nameOptions(q.question, (id) => plan.options[id]?.title),
        result: checked?.result ?? 'open',
        personEstimates: checked?.estimates.map(({ probability, why }) => ({
          chance: estimateLabel(probability),
          why,
        })),
        evidence: checked?.evidence,
        sources: q.sources,
        excluded: !deferred(checked) && !!(checked?.exclude && checked.result === 'refuted'),
      }
    }),
  }
}
export type DecisionFacts = ReturnType<typeof decisionFacts>

export function assumptionLines(plan: DecidingPlan, answers: DecidingAnswers) {
  return (plan.guide?.questions ?? []).map((q, at) => {
    const check = answers.checks?.[at]
    const estimates = check?.estimates ?? []
    const prediction = checkKind(q, check) === 'prediction'
    const showEvidence = !needsRelevance(q, check) && (!prediction || !!estimates.length)
    const next = followUp(q, check)
    const affected = q.option === null ? '' : plan.options[q.option]?.title
    return [
      `${q.mine ? 'My assumption' : 'Sky suggested'}${affected ? ` for “${affected}”` : ''} — ${q.belief}`,
      q.kind || q.mine ? q.impact : '',
      check?.relevance ? `${relevanceQuestion(q, check)} ${RELEVANCE_LABEL[check.relevance]}.` : '',
      ...estimates.map(
        (e, n) =>
          `${n ? 'Revised' : 'My initial estimate'} — ${estimateLabel(e.probability)}${e.why ? ` (${e.why})` : ''}.`,
      ),
      prediction && estimates[0]?.probability != null && q.probability != null
        ? `Sky estimated ${q.probability}%. ${q.basis}`
        : '',
      showEvidence && !deferred(check) && (q.kind || q.mine) ? q.question : '',
      `${checkStatus(check)}. ${check?.evidence ?? ''}`,
      next && (showEvidence || check?.relevance === 'execution') ? `To check — ${next}` : '',
      !deferred(check) && check?.result === 'refuted' && check.exclude && affected ? `I set aside “${affected}”.` : '',
      ...(showEvidence ? q.sources : []).map(
        (s) => `${s.kind} · ${s.day ? `${s.day} · ` : ''}${s.file} — “${s.quote}”`,
      ),
    ]
      .filter(Boolean)
      .join(' ')
      .replace(/\s+/g, ' ')
      .trim()
  })
}
