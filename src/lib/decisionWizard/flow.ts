import type { DecidedAnswers, DecidingAnswers, WizardAnswers } from './answers.ts'
import { decidedDefaults, decidingDefaults } from './defaults.ts'
import { checkStatus, deferred, eligible, needsEstimate, needsRelevance, relevanceQuestion } from './guidance.ts'
import type { DecidingPlan, WizardPlan } from './plan.ts'
import { decisionReadiness, evidenceStep, READINESS_LABEL, readinessForStep, type Readiness } from './readiness.ts'
import { decidedReady, decidedScreens, decidingReady, decidingScreens, type Screen } from './screens.ts'
import type { WizardSession } from './session.ts'

type Operation = 'investigate' | 'frontier' | 'open' | 'save'
type Action = { kind: 'move' | 'seal'; to: string } | { kind: Operation | 'later' }
export type WizardFlow = {
  screen: Screen
  back?: string
  primary: Action & { label: string }
  ready: boolean
  hidden: boolean
  readiness?: Readiness
  investigate: boolean
  reviewOutcomes: boolean
}

function path(plan: WizardPlan, answers: WizardAnswers) {
  return plan.kind === 'deciding' ? decidingScreens(plan, answers as DecidingAnswers) : decidedScreens(plan)
}

function ready(plan: WizardPlan, answers: WizardAnswers, id: string) {
  return plan.kind === 'deciding'
    ? decidingReady(id, plan, answers as DecidingAnswers)
    : decidedReady(id, answers as DecidedAnswers)
}

function firstMissing(plan: WizardPlan, answers: WizardAnswers, screens: Screen[], stop?: string) {
  for (const { id } of screens) {
    if (id === stop) break
    if (!ready(plan, answers, id) || (id === 'instinct' && !(answers as DecidingAnswers).sealed)) return id
  }
}

/** Use the same prerequisites for the page's actions and for direct requests to the service. */
export function actionBlocker(plan: WizardPlan, answers: WizardAnswers, operation: Operation): string | undefined {
  const screens = path(plan, answers)
  const guided = plan.kind === 'deciding' ? plan.guide : undefined
  if (!guided && (operation === 'investigate' || operation === 'frontier'))
    return 'Only guided decisions can request an investigation or assessment.'
  if (operation === 'open' && screens.at(-1)?.id !== 'open')
    return 'Choose what to check and a day to decide by before saving as open.'
  if (operation === 'save' && screens.at(-1)?.id === 'open')
    return 'Finish checking the assumptions before recording this decision.'
  if (plan.kind === 'deciding' && guided && operation !== 'investigate') {
    const status = decisionReadiness(plan, answers as DecidingAnswers)
    if (status.state === 'waiting')
      return `You said “${status.belief}” could change your decision. ${status.next} Review this assumption before deciding.`
  }
  const stop = operation === 'investigate' ? 'forecast' : operation === 'frontier' ? 'answer' : undefined
  const missing = firstMissing(plan, answers, screens, stop)
  if (missing === 'answer' && guided && !guided.assessment) return 'Get the Frontier assessment before saving.'
  if (missing)
    return stop
      ? 'Finish the current question before asking Sky to continue.'
      : 'The wizard has a step left to answer before this can be saved.'
}

/** Revisiting a step, loading an old run and following a link all observe the same evidence gate. */
export function stepFor(plan: WizardPlan, answers: WizardAnswers, requested: string | null): string {
  const screens = path(plan, answers)
  const target = screens.find((s) => s.id === requested)
  if (!target) return screens[0]!.id
  if (plan.kind !== 'deciding' || !plan.guide) return target.id
  const mine = answers as DecidingAnswers
  const required = evidenceStep(target.id, decisionReadiness(plan, mine))
  if (required !== target.id && required) return required
  const missing = firstMissing(plan, answers, screens, target.id)
  // The history links let the person revisit any check, including one after an unanswered check.
  if (missing?.startsWith('check:') && target.id.startsWith('check:')) return target.id
  if ((missing ?? target.id) === 'answer' && !plan.guide.assessment) return 'call'
  if (missing) return missing
  return target.id
}

/** A manual check and a model investigation both append a question. Reused advice follows the same path as new advice. */
export function stepAfterWork(plan: DecidingPlan, answers: DecidingAnswers) {
  const guide = plan.guide
  if (!guide) throw new Error('A guided decision is required.')
  return stepFor(plan, answers, guide.assessment ? 'answer' : `check:${guide.questions.length - 1}`)
}

/** Only entering a step applies suggestions. Resuming must keep even a deliberately empty answer. */
export function enterStep(plan: WizardPlan, answers: WizardAnswers, move: { kind: 'move' | 'seal'; to: string }) {
  const draft = move.kind === 'seal' ? { ...answers, sealed: true } : answers
  const step = stepFor(plan, draft, move.to)
  if (plan.kind === 'decided') return { step, answers: decidedDefaults(step, plan, draft as DecidedAnswers) }
  const next = decidingDefaults(step, plan, draft as DecidingAnswers)
  if (step === 'call' && next.final === 'again') delete next.final
  return { step, answers: next }
}

function primary(
  id: string,
  next: string,
  plan: WizardPlan,
  answers: WizardAnswers,
  status?: Readiness,
): WizardFlow['primary'] {
  const move = (label: string, to = next) => ({ kind: 'move' as const, label, to })
  const guide = plan.kind === 'deciding' && plan.guide
  const mine = answers as DecidingAnswers
  if (id === 'record') return { kind: 'save', label: guide ? 'Mark as decided' : 'Save decision' }
  if (id === 'open') return { kind: 'open', label: 'Save as open' }
  if (id === 'answer' && mine.final === 'again') return move('Continue', 'call')
  if (!guide) return move('Continue')
  if (id === 'instinct' && !mine.sealed) return { kind: 'seal', label: 'Seal first instinct', to: next }
  if (id === 'trade' && !guide.questions.length) return { kind: 'investigate', label: 'Investigate with Sky' }
  if (id.startsWith('check:') && next === 'forecast') {
    if (status?.state === 'waiting')
      return id === `check:${status.at}`
        ? { kind: 'later', label: 'Save and finish later' }
        : move('Review missing evidence', `check:${status.at}`)
    if (deferred(mine.checks?.[guide.questions.length - 1]))
      return { kind: 'investigate', label: 'Find the next question' }
    return move('Review outcomes')
  }
  if (id === 'forecast') return move('Compare options')
  if (id === 'call') return { kind: 'frontier', label: 'Get Frontier assessment' }
  if (id === 'answer') return move('Plan first action')
  return move('Continue')
}

export function wizardFlow(plan: WizardPlan, answers: WizardAnswers, step: string | null): WizardFlow {
  const screens = path(plan, answers)
  const id = stepFor(plan, answers, step)
  const index = screens.findIndex((s) => s.id === id)
  const screen = screens[index]!
  const mine = answers as DecidingAnswers
  const guide = plan.kind === 'deciding' ? plan.guide : undefined
  const at = id.startsWith('check:') ? Number(id.slice(6)) : -1
  const q = guide?.questions[at]
  const check = mine.checks?.[at]
  const readiness = plan.kind === 'deciding' ? readinessForStep(plan, mine, id) : undefined
  const action = primary(id, screens[index + 1]?.id ?? id, plan, answers, readiness)
  const complete = ready(plan, answers, id)
  const allowed =
    action.kind === 'move' ||
    action.kind === 'seal' ||
    action.kind === 'later' ||
    !actionBlocker(plan, answers, action.kind)
  return {
    screen,
    back: screens[index - 1]?.id,
    primary: action,
    ready: complete && allowed,
    hidden: !!q && (needsEstimate(q, check) || needsRelevance(q, check)),
    readiness,
    investigate:
      !!guide &&
      (!!q || ['trade', 'forecast', 'call', 'answer'].includes(id)) &&
      !actionBlocker(plan, answers, 'investigate'),
    reviewOutcomes: !!q && action.kind === 'investigate',
  }
}

/** Use the same next step on the overview and the list as the one the wizard will resume. */
export function nextQuestion({ plan, step: requested, work, answers }: WizardSession): { next?: string } {
  if (plan?.kind !== 'deciding' || !plan.guide) return {}
  if (work?.error)
    return { next: work.kind === 'frontier' ? 'Retry the Frontier assessment' : 'Review the interrupted investigation' }
  if (work)
    return { next: work.kind === 'frontier' ? 'Frontier is weighing the alternatives' : 'Sky is checking the evidence' }
  const mine = answers as DecidingAnswers
  const {
    screen: { id: step },
    readiness: status,
    primary,
  } = wizardFlow(plan, answers, requested)
  if (status) {
    const next = status.state !== 'ready' ? status.next : step === 'call' ? 'What would you do now?' : 'Review outcomes'
    return { next: `${READINESS_LABEL[status.state]} · ${next}` }
  }
  if (step === 'forecast' && !eligible(plan, mine).length) return { next: 'Review the options you set aside' }
  if (step.startsWith('check:')) {
    const at = Number(step.slice(6))
    const q = plan.guide.questions[at]
    if (q) {
      const check = mine.checks?.[at]
      const relevance = relevanceQuestion(q, check)
      if (relevance && !check?.relevance) return { next: relevance }
      if (deferred(check))
        return {
          next: `${checkStatus(check)} · ${primary.kind === 'investigate' ? primary.label : 'Continue investigating'}`,
        }
      return {
        next: needsEstimate(q, check)
          ? `How likely is this? ${q.belief}`
          : q.kind || q.mine
            ? q.question
            : 'Review the evidence or leave this question open',
      }
    }
  }
  const prompts: Record<string, string> = {
    frame: 'Clarify the question',
    options: 'Which options are worth weighing?',
    instinct: 'Record your first instinct',
    wants: 'What do you want from it?',
    top: 'Which priority comes first?',
    trade: 'What are you willing to sacrifice?',
    answer: 'Review the Frontier assessment',
    first: 'What’s the first step?',
    record: 'Review and record your decision',
  }
  return { next: prompts[step] }
}
