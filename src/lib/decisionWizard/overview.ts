import type { DecidingAnswers } from './answers.ts'
import { reviewAt } from './followUp.ts'
import {
  checkReady,
  deferred,
  eligible,
  followUp,
  nameOptions,
  needsEstimate,
  needsRelevance,
  relevanceQuestion,
  selected,
  type Inquiry,
} from './guidance.ts'
import type { DecidingPlan, PlanHinge } from './plan.ts'
import { decisionReadiness, READINESS_LABEL } from './readiness.ts'

/** A dependency from framing stays a suggestion until the person or Sky investigates it.
 * Never insert suggestions into the indexed questions. Older answers and revisions depend on those indices. */
export function suggestedAssumptions(plan: DecidingPlan, answers: DecidingAnswers) {
  const key = (text: string) =>
    text
      .trim()
      .toLowerCase()
      .replace(/\s+/g, ' ')
      .replace(/[.?!]$/, '')
  const recorded = new Set(plan.guide?.questions.map((q) => key(q.belief)))
  const suggestions = new Map<string, { hinge: PlanHinge; options: number[] }>()
  for (const option of selected(plan, answers)) {
    for (const hinge of plan.options[option]!.hinges) {
      const id = key(hinge.belief)
      if (!id || recorded.has(id)) continue
      const entry = suggestions.get(id) ?? { hinge, options: [] }
      if (!entry.options.includes(option)) entry.options.push(option)
      if (!entry.hinge.checkFirst && hinge.checkFirst) entry.hinge = hinge
      suggestions.set(id, entry)
    }
  }
  return [...suggestions.values()].map(({ hinge, options }) => ({
    hinge,
    options,
    inquiry: {
      fromPlan: true,
      option: options.length === 1 ? options[0]! : null,
      belief: hinge.belief,
      impact: '',
    } satisfies Inquiry,
  }))
}

type Focus = {
  label: string
  title: string
  reason: string
  next: string
  canDecide: boolean
} & (
  | { target: 'priorities' | 'options' | 'decide' | 'assessment' }
  | { target: 'research'; inquiry?: Inquiry }
  | { target: 'assumption' | 'forecast'; at: number }
)

function priorityOf(plan: DecidingPlan, answers: DecidingAnswers) {
  const wants = answers.wants ?? []
  const at = wants.length === 1 ? wants[0] : answers.top
  return at !== undefined && wants.includes(at) ? plan.wants[at] : undefined
}

/** Optional suggestions and forecasts never block a decision. Unfinished work on a removed alternative stays
 * in the history and applies again when that option returns to the shortlist. */
export function overviewBlocker(
  plan: DecidingPlan,
  answers: DecidingAnswers,
  status = decisionReadiness(plan, answers),
) {
  if (!eligible(plan, answers).length) return 'options'
  if (status.state === 'waiting') return status.at
  if (!priorityOf(plan, answers) || !answers.sacrifice?.trim()) return 'priorities'
  const shortlist = selected(plan, answers)
  const at = plan.guide?.questions.findIndex(
    (q, n) => (q.option === null || shortlist.includes(q.option)) && !checkReady(q, answers.checks?.[n]),
  )
  return at === -1 ? undefined : at
}

/** The list, overview and service agree on what matters next. A useful question can be optional.
 * Give precedence to a fact the person marked pivotal, even if a newer investigation is unfinished. */
export function overviewFocus(plan: DecidingPlan, answers: DecidingAnswers): Focus {
  const status = decisionReadiness(plan, answers)
  const blocker = overviewBlocker(plan, answers, status)
  const atReview = reviewAt(plan, answers)
  const revisit = plan.guide?.questions[atReview]
  if (revisit) {
    const label = revisit.research?.unread ? 'New evidence' : 'To-do completed'
    return {
      target: 'assumption',
      at: atReview,
      label,
      title: revisit.belief,
      reason: revisit.research?.unread
        ? 'Review the new sources and decide whether they change your assessment.'
        : 'Record what you learned. The assumption stays open until you verify it.',
      next: `${label} · ${revisit.belief}`,
      canDecide: blocker === undefined,
    }
  }
  if (blocker === 'options')
    return {
      target: 'options',
      label: 'Options set aside',
      title: 'Which options are still possible?',
      reason: 'Every option depends on an assumption you ruled out. Revisit the evidence or change the shortlist.',
      next: 'Review the options you set aside',
      canDecide: false,
    }
  if (blocker === 'priorities') {
    const main = priorityOf(plan, answers)
    const title = main ? 'What are you willing to sacrifice?' : 'What matters most in this decision?'
    return {
      target: 'priorities',
      label: 'Start here',
      title,
      next: title,
      canDecide: false,
      reason: main
        ? `What can give way to protect “${main.title}”?`
        : 'Review Sky’s suggestions and choose what comes first when your priorities conflict.',
    }
  }

  const questions = plan.guide?.questions ?? []
  if (blocker === undefined && plan.guide?.assessment && answers.call !== undefined)
    return {
      target: 'assessment',
      label: 'Frontier assessment ready',
      title: 'Review your assessment',
      reason: 'Compare your answer with Frontier’s recommendation and decide whether to keep it or change it.',
      next: 'Review the Frontier assessment',
      canDecide: true,
    }
  const waiting = status.state === 'waiting'
  const at = blocker ?? (status.state === 'investigate' ? status.at : -1)
  const q = questions[at]
  if (q) {
    const check = answers.checks?.[at]
    const clean = (s: string) => nameOptions(s, (i) => plan.options[i]?.title)
    const belief = q.mine ? q.belief : clean(q.belief)
    const relevance = needsRelevance(q, check)
    const estimate = needsEstimate(q, check)
    const prompt = relevance
      ? clean(relevanceQuestion(q, check)!)
      : estimate
        ? `How likely is this? ${belief}`
        : q.kind && !q.mine && q.kind !== 'prediction'
          ? clean(q.question)
          : belief
    const title = prompt.length > 150 ? (estimate ? 'How likely is this outcome?' : 'What can you confirm?') : prompt
    const impact = q.kind || q.mine ? clean(q.impact) : ''
    const action = status.state !== 'ready' && at === status.at ? status.next : followUp(q, check)
    const why = waiting
      ? (impact || 'You said the answer could change your decision.') + ' Verify it before asking Frontier.'
      : relevance
        ? 'Decide whether this affects the outcome or only how you would put it into practice.'
        : impact ||
          (estimate
            ? 'Give your estimate before seeing what Sky found.'
            : 'Review the evidence or record what would settle this.')
    const reason = title === prompt ? why : `${belief} ${why}`
    const label = waiting
      ? READINESS_LABEL.waiting
      : blocker !== undefined
        ? 'Next question'
        : READINESS_LABEL.investigate
    return {
      target: 'assumption',
      at,
      label,
      title,
      reason: action && !estimate && !relevance ? `${reason} ${action}` : reason,
      next: blocker !== undefined && !waiting ? prompt : `${label} · ${action ?? title}`,
      canDecide: blocker === undefined,
    }
  }
  const options = eligible(plan, answers)
  const suggested = suggestedAssumptions(plan, answers).find(
    ({ hinge, options: affected }) => hinge.checkFirst && affected.some((n) => options.includes(n)),
  )
  if (suggested?.hinge.checkFirst) {
    const { question, why } = suggested.hinge.checkFirst
    return {
      target: 'research',
      inquiry: suggested.inquiry,
      label: 'Worth checking first',
      title: question,
      reason: why,
      next: question,
      canDecide: true,
    }
  }
  if (!questions.some((q, n) => !deferred(answers.checks?.[n]) && (q.option === null || options.includes(q.option))))
    return {
      target: 'research',
      label: 'Next question',
      title: 'What could change your mind?',
      reason: 'Sky can search your notebook for the assumption most likely to change which option you prefer.',
      next: 'Investigate the assumptions with Sky',
      canDecide: true,
    }
  const missing = options.find((n) => answers.odds?.[n] === undefined)
  if (missing !== undefined && answers.call === undefined) {
    const option = plan.options[missing]!
    return {
      target: 'forecast',
      at: missing,
      label: READINESS_LABEL.ready,
      title: `How likely is success if you choose “${option.short}”?`,
      reason: `The outcome you want is “${option.outcomes[0]?.text ?? option.question}” You can leave the estimate open.`,
      next: `${READINESS_LABEL.ready} · Review outcomes`,
      canDecide: true,
    }
  }
  return {
    target: 'decide',
    label: READINESS_LABEL.ready,
    title: 'What would you do now?',
    reason: 'Make your own assessment first. Then compare it with Frontier’s independent recommendation.',
    next: `${READINESS_LABEL.ready} · Make your assessment`,
    canDecide: true,
  }
}
