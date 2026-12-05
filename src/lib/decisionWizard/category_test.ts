import { createSecret } from '#lib/secrets/marshal.ts'
import { TestSecretsProvider } from '#lib/secrets/TestSecretsProvider.ts'
import { decisionModel } from '#shared/ai/decisions.ts'
import type { AIUsageRecord } from '#shared/ai/usageLog.ts'
import { assert, test } from '#test'
import { createDecisionCategorizer, withCategory } from './category.ts'
import { sampleDecidedPlan, sampleDecidingPlan } from './testHelpers.ts'

function answer(category: 'Personal' | 'Professional', probability = 0.97) {
  return {
    model: 'jev-test',
    answers: {
      category: {
        type: 'choice',
        choice: category,
        confidence: probability,
        probabilities: { Personal: 1 - probability, Professional: 1 - probability, [category]: probability },
      },
    },
    usage: { input_tokens: 80, output_tokens: 0 },
  }
}

function fixture(secrets = new TestSecretsProvider({ 'typesafe/main': createSecret('synthetic-key') })) {
  const calls: Array<{ state: Record<string, string>; questions: Record<string, unknown> }> = []
  const usage: AIUsageRecord[] = []
  const control = { response: () => Response.json(answer('Personal')) }
  const categorize = createDecisionCategorizer({
    model: decisionModel('default', {
      secrets,
      fetch: (async (_url, init) => {
        calls.push(JSON.parse(String(init?.body)))
        return control.response()
      }) as typeof fetch,
    }),
    sink: (record) => {
      usage.push(record)
    },
  })
  return { calls, control, usage, categorize }
}

/** The category, or 'rejected' when the plan would keep the one it already had. */
async function outcome(categorizing: Promise<string>): Promise<string> {
  try {
    return await categorizing
  } catch {
    return 'rejected'
  }
}

test('a decision is judged Personal or Professional by its own words and its situation', async () => {
  const f = fixture()
  const health = await f.categorize({
    statement: 'Run a marathon in the fall',
    situation: 'You have run twice a week since spring.',
  })
  f.control.response = () => Response.json(answer('Professional'))
  const work = await f.categorize({
    statement: 'Let Jane Doe go',
    why: 'It came up in the sales review.',
    situation: 'Jane Doe has missed her number for three quarters.',
  })
  assert({
    given: 'a decision about the person’s own fitness, and one about someone on their team',
    should: 'return the decision model’s pick for each, send only the decision’s words, and log the usage',
    actual: [
      [health, work],
      f.calls.map((call) => call.state),
      Object.keys(f.calls[0]!.questions),
      f.usage.map((u) => u.provider),
    ],
    expected: [
      ['Personal', 'Professional'],
      [
        { decision: 'Run a marathon in the fall', situation: 'You have run twice a week since spring.' },
        {
          decision: 'Let Jane Doe go',
          where_it_came_up: 'It came up in the sales review.',
          situation: 'Jane Doe has missed her number for three quarters.',
        },
      ],
      ['category'],
      ['typesafe', 'typesafe'],
    ],
  })
})

test('an answer the decision model cannot stand behind is rejected, never guessed from', async () => {
  const f = fixture()
  const decision = { statement: 'Run a marathon in the fall', situation: 'You have run twice a week since spring.' }
  const valid = answer('Personal').answers.category
  const results: string[] = []
  for (const invalid of [
    { ...valid, choice: 'Family' },
    { ...valid, probabilities: { Personal: 0.05, Professional: 0.95 } },
    { ...valid, probabilities: {} },
  ]) {
    f.control.response = () => Response.json({ ...answer('Personal'), answers: { category: invalid } })
    results.push(await outcome(f.categorize(decision)))
  }
  f.control.response = () => Response.json({ message: 'Synthetic outage' }, { status: 503 })
  results.push(await outcome(f.categorize(decision)))
  const noKey = fixture(new TestSecretsProvider({}))
  results.push(await outcome(noKey.categorize(decision)))
  assert({
    given: 'an unknown label, a pick its own probabilities contradict, no probabilities, an outage, and no key',
    should: 'reject each one, and ask nothing when there is no key',
    actual: [results, noKey.calls.length],
    expected: [Array(5).fill('rejected'), 0],
  })
})

test('a plan takes the decision model’s category, and keeps its own when the model cannot answer', async () => {
  const asked: Array<{ statement: string; why?: string; situation: string }> = []
  const deciding = sampleDecidingPlan()
  const decided = sampleDecidedPlan()
  const personal = await withCategory(deciding, { statement: 'Who leads sales', why: 'Journal, Jun 12' }, async (d) => {
    asked.push(d)
    return 'Personal'
  })
  const kept = await withCategory(decided, { statement: 'No senior hires' }, async () => {
    throw new Error('Synthetic outage')
  })
  assert({
    given:
      'two plans the reasoning model called Professional: one the decision model calls Personal, one it cannot judge',
    should:
      'change only the category of the first, judge it on the person’s words and the plan’s situation, and leave the second as it was',
    actual: [personal.category, { ...personal, category: deciding.category }, asked, kept],
    expected: [
      'Personal',
      deciding,
      [{ statement: 'Who leads sales', why: 'Journal, Jun 12', situation: deciding.context }],
      decided,
    ],
  })
})
