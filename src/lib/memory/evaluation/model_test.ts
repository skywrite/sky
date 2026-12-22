import { assert, test } from '#test'
import { scenarios } from './cases.ts'
import { compareAnswers, modelRates, preview } from './model.ts'
import { replay } from './replay.ts'

test('model comparison - scoped pricing preview and blind paired review', async () => {
  const report = await replay(scenarios.filter((item) => item.id === 'resume'))
  const rates = modelRates(2, 4)
  const plan = preview(report, { provider: 'mock', model: 'demo' }, rates)
  assert({
    given: 'one question and user-supplied prices',
    should: 'price both answers and a separate judgment before making any calls',
    actual: [plan.cases, plan.provider, plan.model, plan.pairs, plan.calls, plan.estimatedUsd],
    expected: [['resume'], 'mock', 'demo', 1, 3, (plan.estimatedInput * 2 + plan.maxOutput * 4) / 1_000_000],
  })
  const calls: string[] = []
  const result = await compareAnswers(report, rates, async (prompt) => {
    calls.push(prompt)
    const text =
      calls.length === 1
        ? 'First response.'
        : calls.length === 2
          ? 'Second response.'
          : prompt.includes('"A":"Second response."')
            ? 'A\nBetter.'
            : 'B\nBetter.'
    return { text, input: 500, output: 100 }
  })
  assert({
    given: 'a reviewer that prefers the second response in either randomized position',
    should: 'hide labels and feedback, reveal the rubric only for review and correctly map the vote back',
    actual: [
      calls.length,
      calls[0].includes('one sentence'),
      calls[1].includes('one sentence'),
      calls[2].includes('applicableLessons'),
      calls.some((p) => /current|proposed|correction|accepted|Ice is frozen/.test(p)),
      result.wins,
      Math.round(result.costUsd * 1_000_000),
    ],
    expected: [3, false, true, true, false, { current: 0, proposed: 1, tie: 0 }, 4200],
  })
})

test('model comparison - malformed votes and missing prices fail visibly', async () => {
  const report = await replay(scenarios.filter((item) => item.id === 'authorship'))
  let errors = 0
  for (const attempt of [
    () => modelRates(undefined, 1),
    () => modelRates(1, -2),
    () => modelRates(Infinity, 2),
    () => compareAnswers(report, modelRates(0, 0), async () => ({ text: 'unclear' })),
  ]) {
    try {
      await attempt()
    } catch {
      errors++
    }
  }
  assert({
    given: 'incomplete pricing or an unparseable review',
    should: 'decline to report a valid comparison',
    actual: errors,
    expected: 4,
  })
})
