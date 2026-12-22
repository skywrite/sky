import { assert, test } from '#test'
import type { DecidingAnswers } from './answers.ts'
import { actionBlocker, enterStep, stepFor, wizardFlow } from './flow.ts'
import type { Question } from './guidance.ts'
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
      'wants',
      plan.wantsSuggested,
      true,
      false,
      'investigate',
      'check:0',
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
  const pause = wizardFlow(plan, blocked, 'check:0')
  const deferred = wizardFlow(plan, { ...answers, checks: { 0: { ...open, relevance: 'execution' } } }, 'check:0')
  plan.guide.questions.push({ ...question, kind: 'prediction' })
  const prediction = wizardFlow(plan, blocked, 'check:1')
  const estimated: DecidingAnswers = {
    ...blocked,
    checks: { 0: open, 1: { result: 'open', estimates: [{ probability: 0, why: 'No time left.' }] } },
  }
  const review = wizardFlow(plan, estimated, 'check:1')
  assert({
    given: 'a critical open fact and a later prediction',
    should: 'allow more investigation, wait for odds and direct the final check back to the pivotal fact',
    actual: [
      pause.primary.kind,
      pause.investigate,
      deferred.primary.kind,
      deferred.reviewOutcomes,
      prediction.hidden,
      prediction.ready,
      review.primary,
      stepFor(plan, estimated, 'forecast'),
      actionBlocker(plan, estimated, 'investigate'),
      !!actionBlocker(plan, estimated, 'frontier'),
      !!actionBlocker(plan, estimated, 'save'),
    ],
    expected: [
      'later',
      true,
      'investigate',
      true,
      true,
      false,
      { kind: 'move', label: 'Review missing evidence', to: 'check:0' },
      'check:0',
      undefined,
      true,
      true,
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
