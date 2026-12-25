import type { DecidedAnswers, DecidingAnswers, WizardAnswers } from './answers.ts'
import { decidedDefaults, decidingDefaults } from './defaults.ts'
import { reviewAt } from './followUp.ts'
import { overviewFocus } from './overview.ts'
import type { DecidingPlan, WizardPlan } from './plan.ts'
import { decisionReadiness } from './readiness.ts'
import { decidedReady, decidedScreens, decidingReady, decidingScreens, type Screen } from './screens.ts'
import type { WizardSession } from './session.ts'

type Operation = 'investigate' | 'frontier' | 'open' | 'save'
type Action = { kind: 'move' | 'seal'; to: string } | { kind: Operation }
export type WizardFlow = {
  screen: Screen
  back?: string
  primary: Action & { label: string }
  ready: boolean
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
  const stop = operation === 'investigate' ? 'overview' : operation === 'frontier' ? 'answer' : undefined
  const missing = firstMissing(plan, answers, screens, stop)
  if (missing === 'overview' && plan.kind === 'deciding') return overviewFocus(plan, answers as DecidingAnswers).next
  if (missing === 'answer' && guided && !guided.assessment) return 'Get the Frontier assessment before saving.'
  if (missing)
    return stop
      ? 'Finish the current question before asking Sky to continue.'
      : 'The wizard has a step left to answer before this can be saved.'
}

/** Revisiting a step, loading an old run and following a link all observe the same evidence gate. */
export function stepFor(plan: WizardPlan, answers: WizardAnswers, requested: string | null): string {
  const screens = path(plan, answers)
  // The old wizard persisted a separate step for each check. Map it on read, without editing the run.
  const previous =
    requested && (requested.startsWith('check:') || ['wants', 'top', 'trade', 'forecast'].includes(requested))
  const id = plan.kind === 'deciding' && plan.guide && previous ? 'overview' : requested
  const target = screens.find((s) => s.id === id)
  if (!target) return screens[0]!.id
  if (plan.kind !== 'deciding' || !plan.guide) return target.id
  const missing = firstMissing(plan, answers, screens, target.id)
  if ((missing ?? target.id) === 'answer' && !plan.guide.assessment) return 'call'
  if (missing) return missing
  return target.id
}

/** A manual check and a model investigation both append a question. Reused advice follows the same path as new advice. */
export function stepAfterWork(plan: DecidingPlan, answers: DecidingAnswers) {
  const guide = plan.guide
  if (!guide) throw new Error('A guided decision is required.')
  return stepFor(plan, answers, guide.assessment ? 'answer' : 'overview')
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

function primary(id: string, next: string, plan: WizardPlan, answers: WizardAnswers): WizardFlow['primary'] {
  const move = (label: string, to = next) => ({ kind: 'move' as const, label, to })
  const guide = plan.kind === 'deciding' && plan.guide
  const mine = answers as DecidingAnswers
  if (id === 'record') return { kind: 'save', label: guide ? 'Mark as decided' : 'Save decision' }
  if (id === 'open') return { kind: 'open', label: 'Save as open' }
  if (id === 'answer' && mine.final === 'again') return move('Continue', 'call')
  if (!guide) return move('Continue')
  if (id === 'instinct' && !mine.sealed) return { kind: 'seal', label: 'Seal first instinct', to: next }
  if (mine.sealed && ['frame', 'options', 'instinct'].includes(id)) return move('Return to overview', 'overview')
  if (id === 'overview') return move('Make my assessment')
  if (id === 'call') return { kind: 'frontier', label: 'Get Frontier assessment' }
  if (id === 'answer') return move('Plan first action')
  return move('Continue')
}

export function wizardFlow(plan: WizardPlan, answers: WizardAnswers, step: string | null): WizardFlow {
  const screens = path(plan, answers)
  const id = stepFor(plan, answers, step)
  const index = screens.findIndex((s) => s.id === id)
  const screen = screens[index]!
  const action = primary(id, screens[index + 1]?.id ?? id, plan, answers)
  const complete = ready(plan, answers, id)
  const allowed = action.kind === 'move' || action.kind === 'seal' || !actionBlocker(plan, answers, action.kind)
  return {
    screen,
    back: screens[index - 1]?.id,
    primary: action,
    ready: complete && allowed,
  }
}

/** Use the same next step on the overview and the list as the one the wizard will resume. */
export function nextQuestion({ plan, step: requested, work, answers }: WizardSession): {
  next?: string
  reviewAt?: number
} {
  if (plan?.kind !== 'deciding' || !plan.guide) return {}
  if (work?.error)
    return { next: work.kind === 'frontier' ? 'Retry the Frontier assessment' : 'Review the interrupted investigation' }
  if (work)
    return { next: work.kind === 'frontier' ? 'Frontier is weighing the alternatives' : 'Sky is checking the evidence' }
  const mine = answers as DecidingAnswers
  const at = reviewAt(plan, mine)
  if (at >= 0) return { next: overviewFocus(plan, mine).next, reviewAt: at }
  const step = stepFor(plan, mine, requested)
  if (step === 'overview') return { next: overviewFocus(plan, mine).next }
  const prompts: Record<string, string> = {
    frame: 'Clarify the question',
    options: 'Which options are worth weighing?',
    instinct: 'Record your first instinct',
    call: 'What would you do now?',
    answer: 'Review the Frontier assessment',
    first: 'What’s the first step?',
    record: 'Review and record your decision',
  }
  return { next: prompts[step] }
}
