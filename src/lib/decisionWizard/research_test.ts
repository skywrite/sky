import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import * as path from 'node:path'
import { aiModel } from '#shared/ai/models.ts'
import ProjectStore from '#shared/models/Store/ProjectStore/mod.ts'
import { assert, test } from '#test'
import { withShippedConfig } from '#test/shippedConfig.ts'
import { projectEvidence, type Evidence } from './evidence.ts'
import {
  assumptionLines,
  checkReady,
  decisionFacts,
  eligible,
  needsEstimate,
  needsRelevance,
  type Check,
} from './guidance.ts'
import { checkedQuestion, investigationTask, ResearchAnswer } from './research.ts'
import { sampleDecidingPlan, SAMPLE_TODAY } from './testHelpers.ts'
import { assessmentPrompt, decisionLanguageModel, investigationPrompt } from './think.ts'

withShippedConfig()

test('the decision workflow reserves maximum effort for the independent assessment', () => {
  const models = (['decision-research', 'decision-framing', 'frontier'] as const).map(decisionLanguageModel)
  assert({
    given: 'the shipped models for research, framing and the final assessment',
    should: 'use Astra at each stage without changing the shared Frontier or Reasoning preset',
    actual: [
      ...models.map(({ model, providerOptions }) => [
        (model as { modelId: string }).modelId,
        providerOptions?.openai?.reasoningEffort,
      ]),
      aiModel('frontier').providerOptions?.openai?.reasoningEffort,
      (aiModel('reasoning').model as { modelId: string }).modelId,
    ],
    expected: [
      ['gpt-6.3-astra', 'medium'],
      ['gpt-6.3-astra', 'high'],
      ['gpt-6.3-astra', 'max'],
      'xhigh',
      'claude-opus-5-6',
    ],
  })
})

test('Sky checks the exact quote before presenting a finding and Frontier gets only the decision record', async () => {
  const plan = sampleDecidingPlan()
  const facts = decisionFacts(plan, {
    frame: 0,
    options: [0, 1],
    instinct: 0,
    call: 1,
    reason: 'Private answer',
    final: 'keep',
  })
  const evidence: Evidence[] = [
    {
      file: 'notes/example.md',
      kind: 'Meeting',
      day: SAMPLE_TODAY,
      text: 'We have a July\nstart date. Unrelated passage.',
    },
  ]
  const inquiry = { belief: 'The team can start in July.', option: 1, impact: 'We could launch on time.' }
  const answer = ResearchAnswer.parse({
    kind: 'prediction',
    relevance: null,
    nextStep: 'Confirm the date.',
    belief: 'The team can start soon.',
    option: null,
    impact: 'This affects launch.',
    probability: 0,
    basis: 'We have missed earlier deadlines.',
    finding: 'A start date is scheduled.',
    sources: [{ source: 0, quote: 'a July start date' }],
    question: 'Has the team confirmed?',
    suggestions: ['No response yet.'],
  })
  const q = checkedQuestion(answer, evidence, facts, inquiry)
  const unchecked = checkedQuestion({ ...answer, sources: [] }, [], facts)
  const rejected = (altered: typeof answer) => {
    try {
      checkedQuestion(altered, evidence, facts)
      return false
    } catch {
      return true
    }
  }
  assert({
    given: 'the person’s own belief, a matching quote across a line break and several unreliable answers',
    should:
      'keep their exact wording, preserve zero, discard unsupported findings and reject invented quotes and options',
    actual: [
      q.belief,
      q.mine,
      checkedQuestion(answer, evidence, facts, { ...inquiry, fromPlan: true }).mine,
      q.option,
      q.sources[0]?.file,
      q.probability,
      unchecked.finding === answer.finding,
      rejected({ ...answer, sources: [{ source: 0, quote: 'a May start date' }] }),
      rejected({ ...answer, option: 3 }),
    ],
    expected: [inquiry.belief, true, false, 1, evidence[0]?.file, 0, false, true, true],
  })
  plan.guide = {
    format: 'selection',
    sacrifices: [],
    questions: [q],
    assessment: { pick: 0, why: 'Previous recommendation', risk: 'Delay', reconsider: 'Wait', firstStep: '' },
  }
  const before = assumptionLines(plan, {}).join(' ')
  const after = decisionFacts(plan, {
    frame: 0,
    options: [0, 1],
    odds: { 0: 2 },
    checks: { 0: { estimates: [{ probability: 65, why: 'The team confirmed.' }], result: 'open' } },
    instinct: 0,
    sealed: true,
    call: 1,
    reason: 'Private answer',
  })
  const recheck = { ...inquiry, recheck: true }
  assert({
    given: 'a targeted follow-up for an existing belief',
    should: 'use the research assignment and accept a verified citation for that same question',
    actual: [investigationTask(after, recheck), checkedQuestion(answer, evidence, after, recheck).sources],
    expected: ['decision-research', q.sources],
  })
  const followUp = (check: Partial<Check>) =>
    investigationTask(
      decisionFacts(plan, {
        checks: { 0: { estimates: [], ...check } },
      }),
    )
  assert({
    given: 'routine research, a proposed assumption and follow-ups after different answers',
    should: 'spend more effort challenging assumptions and revisiting high-impact or disputed evidence',
    actual: [
      investigationTask(facts),
      investigationTask(facts, inquiry),
      followUp({ relevance: 'decision' }),
      followUp({ relevance: 'unsure' }),
      followUp({ result: 'refuted' }),
      followUp({ evidence: 'The start date changed.' }),
      followUp({
        estimates: [
          { probability: 30, why: 'Before' },
          { probability: 60, why: 'After' },
        ],
      }),
      followUp({ relevance: 'execution', result: 'refuted' }),
      followUp({ relevance: 'none' }),
      followUp({ relevance: 'decision', result: 'confirmed' }),
    ],
    expected: [
      'decision-research',
      'decision-framing',
      'decision-framing',
      'decision-framing',
      'decision-framing',
      'decision-framing',
      'decision-framing',
      'decision-research',
      'decision-research',
      'decision-research',
    ],
  })
  const investigation = await investigationPrompt(SAMPLE_TODAY, facts, evidence, inquiry)
  const assessment = await assessmentPrompt(SAMPLE_TODAY, after)
  assert({
    given: 'rendered prompts and an initial estimate',
    should:
      'withhold evidence until the estimate and pass only matched excerpts and the person’s estimates to the final model',
    actual: [
      before.includes(q.question),
      before.includes('a July start date'),
      investigation.includes('Unrelated passage'),
      assessment.includes('a July start date'),
      assessment.includes('Unrelated passage'),
      assessment.includes('65%'),
      assessment.includes('40–60%'),
      [assessment, investigation].some((s) =>
        /Private answer|Previous recommendation|"(call|instinct|rank|sealed|final)":/.test(s),
      ),
    ],
    expected: [false, false, true, true, false, true, true, false],
  })
})

test('A fact needs a source, a finding needs evidence, and only a prediction takes odds', () => {
  const plan = sampleDecidingPlan()
  const facts = decisionFacts(plan, {})
  const source: Evidence = {
    file: 'notes/schedule.md',
    day: SAMPLE_TODAY,
    kind: 'Meeting',
    text: 'The pilot ends in July.',
  }
  const answer = ResearchAnswer.parse({
    kind: 'fact',
    belief: 'The pilot ends in July.',
    option: 0,
    impact: 'Option 0 would need more time.',
    relevance: 'If the deadline moved, what would change?',
    nextStep: 'Ask the team lead for the schedule.',
    probability: 75,
    basis: 'An opinion',
    suggestions: ['It seems likely.'],
    question: 'When does the pilot end?',
    finding: 'The team set a July deadline.',
    sources: [{ source: 0, quote: source.text }],
  })
  const q = checkedQuestion(answer, [source], facts)
  const missing = checkedQuestion({ ...answer, sources: [] }, [], facts)
  const pending: Check = { estimates: [], result: 'open' }
  const active: Check = { ...pending, relevance: 'decision' }
  const forecast = { ...q, kind: 'prediction' as const }
  assert({
    given: 'a fact with speculative suggestions and a second copy without a citation',
    should: 'use the named alternative, remove guesses and leave an unsupported fact for verification',
    actual: [
      q.kind,
      q.impact,
      q.probability,
      q.basis,
      q.suggestions,
      missing.kind,
      missing.sources,
      missing.finding === answer.finding,
    ],
    expected: ['fact', `“${plan.options[0]!.title}” would need more time.`, null, '', [], 'verification', [], false],
  })
  assert({
    given: 'an unresolved issue, a confirmed fact and a prediction',
    should: 'ask relevance first, require evidence for confirmation and collect odds only for a relevant prediction',
    actual: [
      checkReady(q, pending),
      checkReady(missing, active),
      checkReady(q, { ...active, result: 'confirmed' }),
      checkReady(q, { ...active, result: 'confirmed', evidence: source.text }),
      needsEstimate(q, active),
      needsEstimate(forecast, pending),
      needsEstimate(forecast, active),
      needsEstimate(forecast, { ...active, relevance: 'none' }),
    ],
    expected: [false, true, false, true, false, false, true, false],
  })
  plan.guide = { format: 'selection', sacrifices: [], questions: [q] }
  const deferred: Check = { estimates: [], relevance: 'execution', followUp: 'Request the revised schedule.' }
  const answers = { checks: { 0: deferred } }
  const record = assumptionLines(plan, answers).join(' ')
  const model = decisionFacts(plan, answers).assumptions[0]!
  assert({
    given: 'an issue set aside for implementation, even if it previously ruled out an option',
    should: 'keep the follow-up and original source and avoid influencing eligibility',
    actual: [
      checkReady(q, deferred),
      record.includes(deferred.followUp!),
      record.includes(source.file),
      record.includes('75%'),
      model.relevance,
      model.nextStep,
      eligible(plan, { checks: { 0: { ...deferred, result: 'refuted', exclude: true } } }).includes(0),
    ],
    expected: [true, true, true, false, 'execution', deferred.followUp, true],
  })
  plan.guide.questions = [forecast]
  const postponed = assumptionLines(plan, answers).join(' ')
  assert({
    given: 'a prediction set aside for implementation before any estimate',
    should: 'retain the follow-up without revealing evidence or requiring odds',
    actual: [checkReady(forecast, deferred), postponed.includes(deferred.followUp!), postponed.includes(source.file)],
    expected: [true, true, false],
  })
  const older = { ...q, kind: undefined, relevance: undefined }
  const recorded = { estimates: [{ probability: 30, why: 'Earlier estimate' }], result: 'open' as const }
  assert({
    given: 'an older check with and without a recorded estimate',
    should: 'keep prior work complete and ask about relevance only for the unanswered check',
    actual: [
      needsRelevance(older),
      needsRelevance(older, recorded),
      checkReady(older, recorded),
      needsEstimate(older, recorded),
    ],
    expected: [true, false, true, false],
  })
})

test('Investigation checks relevant project documents against their current contents', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'decision-evidence-'))
  try {
    const dir = path.join(root, 'projects', 'open', 'Atlas')
    const brief = path.join(dir, 'brief.md')
    await mkdir(dir, { recursive: true })
    await writeFile(brief, 'The pilot requires daily reports.')
    await writeFile(path.join(dir, 'budget.md'), 'An unrelated discussion.')
    const projects = await ProjectStore.build(path.join(root, 'projects'))
    await writeFile(brief, '---\ntitle: Old title\n---\nThe pilot requires weekly reports.\n<!-- private comment -->')
    const evidence = await projectEvidence(root, projects, 'How often does Atlas require pilot reports?', '')
    const prompt = await investigationPrompt(SAMPLE_TODAY, decisionFacts(sampleDecidingPlan(), {}), evidence)
    assert({
      given: 'a changed project document and a document matching the project name alone',
      should: 'send the fresh, relevant excerpt and its filename without inventing a date or including hidden text',
      actual: [
        evidence.length,
        evidence[0]?.day,
        evidence[0]?.kind,
        evidence[0]?.file,
        prompt.includes('brief.md'),
        prompt.includes('weekly reports'),
        /Old title|daily reports|private comment|unrelated discussion/.test(prompt),
      ],
      expected: [1, null, 'Document', 'projects/open/Atlas/brief.md', true, true, false],
    })
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
