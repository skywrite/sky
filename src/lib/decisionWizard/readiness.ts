import type { DecidingAnswers } from './answers.ts'
import { checkKind, checkReady, deferred, eligible, followUp, nameOptions } from './guidance.ts'
import type { DecidingPlan } from './plan.ts'

export const READINESS_LABEL = {
  ready: 'Ready to decide',
  investigate: 'Worth investigating further',
  waiting: 'Waiting for critical information',
}

export type Readiness =
  | { state: 'ready' }
  | { state: 'investigate' | 'waiting'; at: number; belief: string; next: string }

/**
 * Readiness concerns the evidence after the questions have been answered. The step checks still validate each
 * answer. A forecast is uncertain by nature. Only a missing fact that could change the decision holds up advice.
 */
export function decisionReadiness(plan: DecidingPlan, answers: DecidingAnswers): Readiness {
  const options = eligible(plan, answers)
  let suggestion: Readiness = { state: 'ready' }
  let pivotalForecast = false
  for (const [at, q] of (plan.guide?.questions ?? []).entries()) {
    const check = answers.checks?.[at]
    if (check?.result !== 'open' || deferred(check) || (q.option !== null && !options.includes(q.option))) continue

    const prediction = checkKind(q, check) === 'prediction'
    const pivotal = check.relevance === 'decision'
    if (prediction && check.estimates.at(-1)?.probability != null && !pivotal && check.relevance !== 'unsure') continue
    const waiting = pivotal && !prediction
    const issue = {
      at,
      belief: q.mine ? q.belief : nameOptions(q.belief, (id) => plan.options[id]?.title),
      next:
        followUp(q, check) ??
        (prediction
          ? 'Consider whether a different estimate would change your decision.'
          : 'Check the original source or ask someone who can confirm this.'),
    }
    if (waiting) return { state: 'waiting', ...issue }
    if (suggestion.state === 'ready' || (pivotal && !pivotalForecast)) {
      suggestion = { state: 'investigate', ...issue }
      pivotalForecast = pivotal
    }
  }
  return suggestion
}

/** An older run can already be past an unanswered critical check. Resume at the evidence, before showing advice. */
export function evidenceStep(step: string | null, readiness: Readiness) {
  if (readiness.state === 'waiting' && step && ['forecast', 'call', 'answer', 'first', 'record'].includes(step))
    return `check:${readiness.at}`
  return step
}

/** The list, the decision page and the wizard should agree on the next useful check. */
export function readinessForStep(plan: DecidingPlan, answers: DecidingAnswers, step?: string | null) {
  if (!plan.guide || !step || !eligible(plan, answers).length) return
  const questions = plan.guide.questions
  const status = decisionReadiness(plan, answers)
  if (evidenceStep(step, status) !== step) return status
  if (step.startsWith('check:')) {
    const at = Number(step.slice(6))
    if (status.state === 'waiting' && at === status.at) return status
    if (at !== questions.length - 1 || (status.state !== 'waiting' && deferred(answers.checks?.[at]))) return
  } else if (step !== 'forecast' && step !== 'call') return
  if (status.state === 'waiting' || questions.every((q, at) => checkReady(q, answers.checks?.[at]))) return status
}
