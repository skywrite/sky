import { assert, test } from '#test'
import type { DecidingAnswers } from './answers.ts'
import type { Check, Question } from './guidance.ts'
import { decisionReadiness, evidenceStep, readinessForStep } from './readiness.ts'
import { sampleDecidingPlan } from './testHelpers.ts'

const funding: Question = {
  kind: 'verification',
  belief: 'The pilot has funding.',
  option: 0,
  impact: 'We would need to delay hiring.',
  mine: true,
  probability: null,
  basis: '',
  finding: '',
  sources: [],
  question: 'Has the budget been approved?',
  suggestions: [],
  nextStep: 'Check the budget.',
}

test('readiness distinguishes unresolved facts from forecasts and implementation details', () => {
  const plan = sampleDecidingPlan()
  plan.guide = { format: 'selection', sacrifices: [], questions: [funding] }
  const state = (check: Partial<Check>) =>
    decisionReadiness(plan, { checks: { 0: { result: 'open', estimates: [], ...check } } }).state
  assert({
    given: 'a missing fact with different consequences, a forecast and an estimate revised to zero',
    should: 'wait for a pivotal fact, flag uncertainty, and avoid requiring proof of a prediction',
    actual: [
      state({}),
      state({ relevance: 'unsure' }),
      state({ relevance: 'execution' }),
      state({ relevance: 'none' }),
      state({ relevance: 'decision' }),
      state({ relevance: 'decision', kind: 'fact' }),
      state({ relevance: 'decision', result: 'confirmed', evidence: 'Approved in the budget.' }),
      state({ kind: 'prediction', estimates: [{ probability: null, why: '' }] }),
      state({
        kind: 'prediction',
        estimates: [
          { probability: null, why: '' },
          { probability: 0, why: 'New schedule' },
        ],
      }),
      state({ kind: 'prediction', relevance: 'decision', estimates: [{ probability: 30, why: '' }] }),
    ],
    expected: [
      'investigate',
      'investigate',
      'ready',
      'ready',
      'waiting',
      'waiting',
      'ready',
      'investigate',
      'ready',
      'investigate',
    ],
  })
})

test('only a missing fact about a live alternative can hold up the decision', () => {
  const plan = sampleDecidingPlan()
  plan.guide = {
    format: 'selection',
    sacrifices: [],
    questions: [
      { ...funding, option: null, belief: 'The schedule is fixed.' },
      funding,
      { ...funding, belief: 'The role is open.' },
    ],
  }
  const answers: DecidingAnswers = {
    checks: {
      0: { estimates: [], result: 'open' },
      1: { estimates: [], result: 'open', relevance: 'decision', followUp: 'Ask the pilot lead.' },
      2: { estimates: [], result: 'refuted', evidence: 'The role is filled.' },
    },
  }
  const wait = decisionReadiness(plan, answers)
  const removed = decisionReadiness(plan, { ...answers, options: [1, 2] })
  answers.checks![2]!.exclude = true
  assert({
    given: 'a critical check between two others, then a change to the shortlist or an exclusion',
    should: 'focus the saved follow-up, redirect a resumed assessment and stop waiting if that option is removed',
    actual: [
      wait,
      evidenceStep('record', wait),
      evidenceStep('trade', wait),
      removed.state,
      readinessForStep(plan, answers, 'forecast')?.state,
      readinessForStep(plan, answers, 'wants'),
    ],
    expected: [
      { state: 'waiting', at: 1, belief: funding.belief, next: 'Ask the pilot lead.' },
      'check:1',
      'trade',
      'investigate',
      'investigate',
      undefined,
    ],
  })
})
