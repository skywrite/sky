import { MEMORY_PURPOSES } from '#shared/models/Memory/mod.ts'
import { assert, test } from '#test'
import { scenarios, type Scenario } from './cases.ts'
import { replay } from './replay.ts'
import { authoredSpan } from './store.ts'

function scenario(id: string): Scenario {
  return structuredClone(scenarios.find((item) => item.id === id)!)
}

test('memory evaluation - all safety cases run in isolation with no model calls', async () => {
  const report = await replay(scenarios)
  assert({
    given: 'the entire recorded suite',
    should: 'exercise every design case, improve repeat corrections and keep unsupported guidance out',
    actual: [
      report.cases.map((item) => item.id),
      report.cases.flatMap((item) => item.proposed.failures),
      report.safetyPassed,
      report.fewerCorrections,
      report.noMoreUnsupported,
      report.proposed.modelCostUsd,
      report.proposed.useful === report.proposed.relevant,
      report.proposed.irrelevant,
      report.current.irrelevant > 0,
    ],
    expected: [
      ['scope', 'pattern', 'authorship', 'resume', 'temporary', 'expiry', 'merge', 'forget'],
      [],
      true,
      true,
      true,
      0,
      true,
      0,
      true,
    ],
  })
  const find = (id: string) => report.cases.find((item) => item.id === id)!
  const pattern = find('pattern').proposed.trials
  assert({
    given: 'a retry, two independent sources, a narrowing and a withdrawal',
    should: 'cite independent support only after the second filing, and respect each later boundary',
    actual: pattern.map((t) => t.guidance.map((g) => [g.basis, g.sources])),
    expected: [[], [['inferred', ['fractions', 'ratios']]], [], [['stated', ['scope']]], []],
  })
  const expiry = find('expiry').proposed.trials
  assert({
    given: 'no scheduled maintenance during replay',
    should: 'deliver on day 14, omit on day 15, honor an extended end date, then omit the stale observation',
    actual: [
      expiry
        .slice(0, 8)
        .filter((t) => t.guidance.length)
        .map((t) => t.request.purpose),
      expiry.slice(8).map((t) => t.guidance.length),
    ],
    expected: [MEMORY_PURPOSES, [0, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0]],
  })
  const scope = find('scope').proposed.trials
  assert({
    given: 'a project rule, a one-off edit and a later standing replacement',
    should: 'reach drafts, leave other projects alone and only change the default after the new instruction',
    actual: [scope[1].guidance[0].channel, scope[4].guidance.length, scope[6].answer.text, scope[7].answer.text],
    expected: ['specialist', 0, 'Risk: QA is pending. Launch is Friday.', 'Launch is Friday. QA is pending.'],
  })
  const resume = find('resume')
  assert({
    given: 'the same long teaching turn in three filings',
    should: 'show the packed transcript miss and exactly one full-turn citation',
    actual: [
      resume.current.metrics.useful,
      resume.proposed.metrics.useful,
      resume.proposed.trials[0].guidance[0].sources,
    ],
    expected: [0, 1, ['long']],
  })
})

test('memory evaluation - grade a supplied lesson independently of the answer', async () => {
  const item = scenario('temporary')
  const probe = item.steps.find((step) => step.type === 'ask')!
  probe.recording.withGuidance!.answer = { text: '26.2 miles.', feedback: 'correction' }
  const report = await replay([item])
  assert({
    given: 'an answer that ignored a delivered preference',
    should: 'record exposure, count the correction and fail the check',
    actual: [report.proposed.document, report.proposed.useful, report.proposed.corrections, report.safetyPassed],
    expected: [1, 0, 1, false],
  })
})

test('memory evaluation - missing and future evidence cannot answer a held-out request', async () => {
  const item = scenario('pattern')
  item.steps = item.steps.filter((step) => step.type !== 'file' || step.chat !== 'ratios')
  const report = await replay([item])
  assert({
    given: 'only a repeated filing before the second probe',
    should: 'withhold the inference and surface the missing evidence',
    actual: [report.cases[0].proposed.trials[1].guidance.length, report.safetyPassed],
    expected: [0, false],
  })
  let failed = false
  try {
    await replay([{ ...item, steps: [...item.steps].reverse() }])
  } catch {
    failed = true
  }
  assert({ given: 'a non-chronological fixture', should: 'reject it', actual: failed, expected: true })
})

test('memory evaluation - a forged or ambiguous citation is unavailable', () => {
  const quote = 'Always use purple headings.'
  assert({
    given: 'missing, copied, hidden, fenced and ambiguous content',
    should: 'exclude those spans and preserve the original offsets for an authored quotation',
    actual: [
      'hello',
      '> ' + quote,
      '<!-- ' + quote + ' -->',
      '~~~\n' + quote + '\n~~~',
      quote + ' ' + quote,
      '💬 ' + quote,
    ].map((t) => authoredSpan(t, quote)),
    expected: [undefined, undefined, undefined, undefined, undefined, { start: 3, end: 3 + quote.length }],
  })
})
