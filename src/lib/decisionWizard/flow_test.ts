import { assert, test } from '#test'
import type { DecidingAnswers } from './answers.ts'
import { actionBlocker, enterStep, stepFor, wizardFlow } from './flow.ts'
import type { Question } from './guidance.ts'
import { overviewFocus, suggestedAssumptions } from './overview.ts'
import { sampleDecidedPlan, sampleDecidingPlan } from './testHelpers.ts'

const question: Question = {
  mine: true,
  kind: 'verification',
  belief: 'The pilot has funding.',
  impact: 'We may need to wait.',
  question: 'Has the pilot been funded?',
  option: null,
  probability: null,
  basis: '',
  sources: [],
  finding: '',
  suggestions: [],
}

const answers: DecidingAnswers = {
  frame: 0,
  options: [0, 1],
  sealed: true,
  wants: [0],
  sacrifice: 'Delay hiring.',
}

test('the guided path seals an instinct, investigates, gets advice and follows through', () => {
  const plan = sampleDecidingPlan()
  plan.guide = { format: 'selection', questions: [], sacrifices: [] }
  const draft = { frame: 0, options: [0, 1], instinct: null }
  const seal = wizardFlow(plan, draft, 'instinct').primary
  if (seal.kind !== 'seal') throw new Error('The initial answer must be sealed before proceeding.')
  const next = enterStep(plan, draft, seal)
  const trade = wizardFlow(plan, answers, 'trade')
  plan.guide.questions.push(question)
  const unfinished = wizardFlow(plan, answers, 'call')
  const mine: DecidingAnswers = {
    ...answers,
    call: 0,
    checks: { 0: { result: 'confirmed', evidence: 'We have written approval.', estimates: [] } },
  }
  const call = wizardFlow(plan, mine, 'call')
  const missing = stepFor(plan, mine, 'record')
  plan.guide.assessment = {
    pick: 0,
    why: 'Funded',
    risk: 'Delay',
    reconsider: 'Costs rise',
    firstStep: 'Tell the team.',
  }
  const final: DecidingAnswers = { ...mine, final: 'keep', firstStep: { 0: null } }
  const save = wizardFlow(plan, final, 'record')
  assert({
    given: 'a skipped instinct and an assumption that is verified before asking for advice',
    should: 'apply defaults only on entry and return to the first missing answer before showing later steps',
    actual: [
      next.step,
      next.answers.wants,
      'sealed' in next.answers && next.answers.sealed,
      'sealed' in draft,
      trade.primary.kind,
      unfinished.screen.id,
      unfinished.ready,
      call.primary.kind,
      call.ready,
      missing,
      stepFor(plan, mine, 'record'),
      stepFor(plan, { ...mine, final: 'keep' }, 'record'),
      save.back,
      save.primary.kind,
      save.ready,
      actionBlocker(plan, final, 'save'),
    ],
    expected: [
      'overview',
      plan.wantsSuggested,
      true,
      false,
      'move',
      'overview',
      false,
      'frontier',
      true,
      'call',
      'answer',
      'first',
      'first',
      'save',
      true,
      undefined,
    ],
  })
})

test('an open fact, a deferred check and a forecast lead to different actions', () => {
  const plan = sampleDecidingPlan()
  plan.guide = { format: 'selection', questions: [question], sacrifices: [] }
  const open = { result: 'open' as const, relevance: 'decision' as const, estimates: [] }
  const blocked = { ...answers, checks: { 0: open } }
  const pause = overviewFocus(plan, blocked)
  const deferred = overviewFocus(plan, { ...answers, checks: { 0: { ...open, relevance: 'execution' } } })
  plan.guide.questions.push({ ...question, kind: 'prediction' })
  const prediction = wizardFlow(plan, blocked, 'check:1')
  const estimated: DecidingAnswers = {
    ...blocked,
    checks: { 0: open, 1: { result: 'open', estimates: [{ probability: 0, why: 'No time left.' }] } },
  }
  const review = overviewFocus(plan, estimated)
  assert({
    given: 'a critical open fact and a later prediction',
    should: 'keep exploration available and require the pivotal evidence before advice or recording',
    actual: [
      pause.target === 'assumption' && pause.at,
      pause.canDecide,
      deferred.canDecide,
      prediction.screen.id,
      prediction.ready,
      review.target === 'assumption' && review.at,
      stepFor(plan, estimated, 'forecast'),
      stepFor(plan, estimated, 'answer'),
      actionBlocker(plan, blocked, 'investigate'),
      !!actionBlocker(plan, estimated, 'frontier'),
      !!actionBlocker(plan, estimated, 'save'),
    ],
    expected: [0, false, true, 'overview', false, 0, 'overview', 'overview', undefined, true, true],
  })
})

test('the overview picks up existing work and surfaces each remaining dependency once', () => {
  const plan = sampleDecidingPlan()
  const hinge = plan.options[0]!.hinges[0]!
  plan.options[1]!.hinges.push({ ...hinge, belief: hinge.belief.toUpperCase() })
  plan.guide = { format: 'selection', questions: [], sacrifices: [] }
  const before = suggestedAssumptions(plan, answers)
  const steps = ['wants', 'top', 'trade', 'forecast', 'check:0', 'check:3']
  const focus = overviewFocus(plan, answers)
  plan.guide.questions.push({ ...question, mine: false, belief: hinge.belief })
  const review = overviewFocus(plan, answers)
  assert({
    given: 'a sealed draft, the same dependency under two options, and then a targeted check',
    should: 'keep previous indices and deliberate edits, block guesses and let the person investigate elsewhere',
    actual: [
      steps.map((step) => stepFor(plan, answers, step)),
      stepFor(plan, { ...answers, sealed: false }, 'check:0'),
      enterStep(plan, { ...answers, wants: [] }, { kind: 'move', to: 'overview' }).answers.wants,
      before.map((item) => item.options),
      suggestedAssumptions(plan, answers),
      focus.target,
      review.title,
      review.reason.includes(question.impact),
      review.canDecide,
      actionBlocker(plan, answers, 'investigate'),
      !!actionBlocker(plan, { ...answers, call: 1 }, 'frontier'),
    ],
    expected: [
      steps.map(() => 'overview'),
      'instinct',
      [],
      [[0, 1]],
      [],
      'research',
      question.question,
      true,
      false,
      undefined,
      true,
    ],
  })
})

test('a framing question can guide research without committing to a recommendation', () => {
  const plan = sampleDecidingPlan()
  plan.guide = { format: 'selection', questions: [], sacrifices: [] }
  const hinge = plan.options[0]!.hinges[0]!
  hinge.checkFirst = { question: 'When will funding be available?', why: 'An early hire needs funding before launch.' }
  const focus = overviewFocus(plan, answers)
  const removed = overviewFocus(plan, { ...answers, options: [1, 2] })
  plan.guide.questions.push({ ...question, mine: false, option: 0, belief: hinge.belief })
  const resolved = {
    ...answers,
    checks: { 0: { estimates: [], result: 'confirmed' as const, evidence: 'Funds received.' } },
  }
  assert({
    given: 'a question proposed during framing, a changed shortlist and a checked assumption',
    should: 'use the reason and option from framing only while the question is relevant and unchecked',
    actual: [
      focus.title,
      focus.reason,
      focus.target === 'research' && focus.inquiry,
      focus.canDecide,
      removed.target === 'research' && removed.inquiry,
      overviewFocus(plan, resolved).target,
      overviewFocus(plan, { ...resolved, odds: { 0: 0, 1: 2 } }).target,
    ],
    expected: [
      hinge.checkFirst.question,
      hinge.checkFirst.why,
      { fromPlan: true, option: 0, belief: hinge.belief, impact: '' },
      true,
      undefined,
      'forecast',
      'decide',
    ],
  })
})

test('the shorter, full and retrospective paths use the same navigation rules', () => {
  const plan = sampleDecidingPlan()
  const fast: DecidingAnswers = { care: 'fast', frame: 1, call: 0, final: 'again' }
  const again = wizardFlow(plan, fast, 'answer').primary
  if (again.kind !== 'move') throw new Error('The call should be editable.')
  const back = enterStep(plan, fast, again)
  const made = sampleDecidedPlan()
  assert({
    given: 'a changed mind on the fast path, the old check-first path and a recorded decision',
    should: 'clear the old verdict, distinguish an open save and respect the recorded decision’s own sequence',
    actual: [
      wizardFlow(plan, fast, 'call').back,
      back.step,
      'final' in back.answers,
      fast.final,
      wizardFlow(plan, { ...answers, care: 'full', hinge: 'check' }, 'open').primary.kind,
      wizardFlow(made, {}, null).screen.id,
      wizardFlow(made, {}, 'record').ready,
      enterStep(made, {}, { kind: 'move', to: 'wants' }).answers.wants,
    ],
    expected: ['care', 'call', false, 'again', 'open', 'wording', false, made.wants.map((want) => want.title)],
  })
})
