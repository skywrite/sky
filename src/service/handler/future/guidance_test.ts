import { readFile } from 'node:fs/promises'
import * as path from 'node:path'
import type { DecidingAnswers } from '#lib/decisionWizard/answers.ts'
import type { DecisionFacts } from '#lib/decisionWizard/guidance.ts'
import { decidingRecord } from '#lib/decisionWizard/record.ts'
import { sampleDecidingPlan, SAMPLE_TODAY } from '#lib/decisionWizard/testHelpers.ts'
import { assert, test } from '#test'
import { guideProgress } from './guidance.ts'
import { futureFixture } from './testHelpers.ts'

test('A guided decision keeps the person’s independent estimates and only settles against current evidence', async () => {
  const reads: DecisionFacts[] = []
  const calls: DecisionFacts[] = []
  const f = await futureFixture({
    guidance: {
      async investigate(facts) {
        reads.push(facts)
        throw new Error('No model available')
      },
      async assess(facts) {
        calls.push(facts)
        return {
          pick: calls.length === 1 ? 2 : 1,
          why: 'The launch comes first.',
          risk: 'A longer delay could hurt sales.',
          reconsider: 'Reconsider if a contractor becomes available.',
          firstStep: 'Confirm the launch date.',
        }
      },
    },
  })
  try {
    const { id } = await f.wizard.start({ statement: 'Who should lead sales?', decided: false })
    await f.settled(id)
    const answers: DecidingAnswers = {
      frame: 1,
      options: [0, 1, 2],
      wants: [0],
      instinct: 1,
      sealed: true,
      sacrifice: 'Delay new hiring.',
    }
    const progress = (step: string) => f.postWizard(id, 'progress', { step, answers, now: true })
    const work = async (body: object) => {
      const response = await f.postWizard(id, 'work', body)
      if (!response.ok) throw new Error(await response.text())
      return f.settled(id)
    }
    const initial = await (await progress('trade')).json()
    const current = await (await f.app.request(`/decisions/wizard/${id}`)).json()
    delete answers.instinct
    const repeated = await (await progress('trade')).json()
    assert({
      given: 'the same answers submitted again without the sealed field',
      should: 'keep the current revision and the server-only instinct',
      actual: [repeated.revision, (await f.wizard.get(id)).answers as DecidingAnswers],
      expected: [initial.revision, { ...answers, instinct: 1 }],
    })
    const failed = await work({ kind: 'investigate' })
    assert({
      given: 'a first instinct sealed just before an interrupted investigation',
      should: 'withhold it from both responses, the notebook and the investigation',
      actual: [
        initial.answers.instinct,
        current.answers.instinct,
        failed.openText?.includes('## First instinct'),
        'instinct' in reads[0]!,
        failed.work?.error?.includes('No model available'),
      ],
      expected: [undefined, undefined, false, false, true],
    })
    const own = await work({
      kind: 'manual',
      inquiry: {
        kind: 'prediction',
        belief: 'A contractor is free in July.',
        option: 2,
        impact: 'We need help at launch.',
      },
    })
    answers.checks = {
      0: {
        estimates: [
          { probability: 75, why: 'Past availability.' },
          { probability: '20–40%', why: 'The schedule changed.' },
        ],
        result: 'refuted',
        evidence: 'No openings until November.',
        exclude: true,
      },
    }
    answers.call = 0
    await progress('call')
    const rejected = await work({ kind: 'frontier' })
    const answer = await work({ kind: 'frontier' })
    assert({
      given: 'an assumption recorded by hand, an option ruled out and a provisional answer',
      should: 'reject an ineligible recommendation and share the evidence without sharing either answer',
      actual: [
        own.step,
        rejected.work?.error?.includes('shortlist'),
        answer.step,
        calls[0]?.assumptions[0]?.evidence,
        calls[0]?.options[2]?.eligible,
        'instinct' in calls[0]!,
        'call' in calls[0]!,
      ],
      expected: ['overview', true, 'answer', 'No openings until November.', false, false, false],
    })
    answers.call = 1
    answers.beforeAssessment = 2
    const changed = await (await progress('call')).json()
    await work({ kind: 'frontier' })
    const cached = await f.wizard.get(id)
    assert({
      given: 'a rejected assessment, a valid one, then an edited pick and an attempted rewrite of the snapshot',
      should: 'keep the answer that preceded the first valid recommendation privately and reuse that assessment',
      actual: [
        (rejected.answers as DecidingAnswers).beforeAssessment,
        (cached.answers as DecidingAnswers).beforeAssessment,
        'beforeAssessment' in changed.answers,
        calls.length,
      ],
      expected: [undefined, 0, false, 2],
    })
    answers.final = 'keep'
    answers.firstStep = { 1: null }
    await progress('record')
    answers.checks[0]!.evidence = 'No openings until December.'
    await progress('record')
    const stale = await f.postWizard(id, 'save')
    answers.checks[0]!.estimates[0]!.probability = 95
    const rewrite = await progress('record')
    answers.checks[0]!.estimates[0]!.probability = 75
    await work({ kind: 'frontier' })
    answers.decidedAt = '2030-06-18 07:45'
    await progress('record')
    const saved = await f.wizard.save(id)
    const { decision } = await f.store.decision(saved.name)
    const record = await readFile(path.join(f.root, decision.file), 'utf8')
    assert({
      given: 'a revised fact and a second assessment that agrees with the first',
      should: 'require a fresh assessment, keep the original estimate and save the explicit decision time',
      actual: [
        stale.status,
        rewrite.status,
        calls.length,
        calls.at(-1)?.assumptions[0]?.evidence,
        f.made[0]?.when,
        record.includes('75%'),
        record.includes('20–40%'),
        record.includes('## First instinct'),
        record.includes('Before seeing Sky’s assessment I leaned toward “Hire a VP of Sales now”.'),
        'beforeAssessment' in calls.at(-1)!,
        (await f.wizard.weighing(saved.name))?.answers.beforeAssessment,
      ],
      expected: [409, 409, 3, 'No openings until December.', '2030-06-18 07:45', true, true, true, true, false, 0],
    })

    const endpoint = `/decision/${saved.name}/outcome`
    const review = {
      revision: decision.revision,
      date: SAMPLE_TODAY,
      actual: 'Launch went ahead.',
      learned: 'The schedule held.',
      lesson: 'Ask earlier.',
    }
    const added = await f.post(endpoint, review)
    if (!added.ok) throw new Error(await added.text())
    const twice = await f.post(endpoint, review)
    const latest = await f.store.decision(saved.name)
    const more = await f.post(endpoint, { ...review, revision: latest.decision.revision, actual: 'Sales increased.' })
    const reviewed = await readFile(path.join(f.root, decision.file), 'utf8')
    assert({
      given: 'two outcomes and a repeated stale request',
      should: 'append both dated reviews under one heading, preserving the original decision',
      actual: [
        added.status,
        twice.status,
        more.status,
        reviewed.match(/^## Outcome$/gm)?.length,
        reviewed.match(/Launch went ahead\./g)?.length,
        reviewed.includes('Sales increased.'),
        reviewed.includes('75%'),
      ],
      expected: [200, 409, 200, 1, 1, true, true],
    })
  } finally {
    await f.dispose()
  }
})

test('an unresolved deciding fact pauses Frontier and the final save while further investigation remains available', async () => {
  let assessments = 0
  const f = await futureFixture({
    guidance: {
      async investigate() {
        throw new Error('Unexpected investigation')
      },
      async assess() {
        assessments++
        return { pick: 1, why: 'Wait.', risk: 'Delay', reconsider: 'If funded', firstStep: 'Ask the team.' }
      },
    },
  })
  try {
    const { id } = await f.wizard.start({ statement: 'Who should lead sales?', decided: false })
    await f.settled(id)
    const answers: DecidingAnswers = {
      frame: 1,
      options: [0, 1],
      wants: [0],
      sealed: true,
      instinct: null,
      sacrifice: 'Delay hiring.',
      call: 0,
    }
    const progress = (step: string) => f.postWizard(id, 'progress', { step, answers })
    await progress('trade')
    const add = (belief: string) =>
      f.postWizard(id, 'work', {
        kind: 'manual',
        inquiry: { kind: 'verification', belief, option: null, impact: 'We would wait.' },
      })
    await add('Funding is approved.')
    answers.checks = { 0: { estimates: [], relevance: 'decision', result: 'open', followUp: 'Read the budget.' } }
    await progress('check:0')
    const another = await add('The team has a lead.')
    answers.checks[1] = { estimates: [], result: 'confirmed', evidence: 'The org chart lists a lead.' }
    const resumed = await (await progress('call')).json()
    const run = await f.wizard.get(id)
    const blocked = await f.postWizard(id, 'work', { kind: 'frontier' })
    const refused = await f.postWizard(id, 'save')
    assert({
      given: 'an earlier open fact that could change the decision, followed by a confirmed fact',
      should: 'direct the person to the missing evidence and refuse both operations before requesting a model',
      actual: [
        another.status,
        resumed.step,
        (await f.wizard.list()).find((item) => item.id === id)?.next,
        blocked.status,
        (await blocked.json()).message.includes('Read the budget.'),
        refused.status,
        assessments,
        run.work,
        f.made.length,
      ],
      expected: [
        200,
        'overview',
        'Waiting for critical information · Read the budget.',
        409,
        true,
        409,
        0,
        undefined,
        0,
      ],
    })
    answers.checks[0] = { ...answers.checks[0]!, result: 'refuted', evidence: 'The budget excludes hiring.' }
    await progress('call')
    const accepted = await f.postWizard(id, 'work', { kind: 'frontier' })
    const after = await f.settled(id)
    assert({
      given: 'the person verifies the deciding fact',
      should: 'allow the independent assessment to proceed',
      actual: [accepted.status, assessments, after.step],
      expected: [200, 1, 'answer'],
    })
  } finally {
    await f.dispose()
  }
})

test('a run that already showed advice before snapshots existed never invents an independent answer', () => {
  const plan = sampleDecidingPlan()
  const assessment = { pick: 0, why: 'Launch', risk: 'Delay', reconsider: 'New dates', firstStep: 'Ask the team.' }
  plan.guide = { format: 'selection', questions: [], sacrifices: [], assessment }
  const previous = { call: 0, sealed: true, instinct: 1 }
  const changed = guideProgress(plan, previous, { call: 1, sacrifice: 'Delay launch' }, 'call')
  plan.guide.assessment = assessment
  const record = decidingRecord(plan, changed)
  assert({
    given: 'a legacy assessment followed by an edit and reassessment',
    should: 'keep the new advice but omit unverifiable history',
    actual: [
      changed.beforeAssessment,
      record.sections.find((s) => s.heading === 'Independent assessment')?.lines[0]?.startsWith('Sky recommended'),
    ],
    expected: [null, true],
  })
})

test('a suggested assumption can be investigated while another question still needs an answer', async () => {
  const seen: string[] = []
  const f = await futureFixture({
    guidance: {
      async investigate(_facts, inquiry) {
        if (!inquiry?.fromPlan) throw new Error('Expected the selected assumption.')
        seen.push(inquiry.belief)
        return {
          belief: inquiry.belief,
          option: inquiry.option,
          kind: 'verification',
          mine: false,
          impact: 'The hire needs funding.',
          probability: null,
          basis: '',
          finding: '',
          sources: [],
          question: 'When would the funds arrive?',
          suggestions: [],
        }
      },
      async assess() {
        throw new Error('Still awaiting evidence.')
      },
    },
  })
  try {
    const { id } = await f.wizard.start({ statement: 'Who should lead sales?', decided: false })
    await f.settled(id)
    const answers: DecidingAnswers = {
      frame: 1,
      options: [0, 1],
      sealed: true,
      instinct: null,
      wants: [0],
      sacrifice: 'Wait a month.',
    }
    const edit = () => f.postWizard(id, 'progress', { answers, step: 'overview' })
    await edit()
    await f.postWizard(id, 'work', {
      kind: 'manual',
      inquiry: { kind: 'prediction', belief: 'A contractor will be available.', option: null, impact: '' },
    })
    const belief = sampleDecidingPlan().options[0]!.hinges[0]!.belief
    const ask = (option: number) =>
      f.postWizard(id, 'work', { kind: 'investigate', inquiry: { fromPlan: true, option, belief, impact: '' } })
    const wrong = await ask(1)
    const response = await ask(0)
    const run = await f.settled(id)
    const questions = run.plan?.kind === 'deciding' ? run.plan.guide?.questions : undefined
    const repeated = await ask(0)
    answers.checks = { 1: { estimates: [], result: 'confirmed', evidence: 'The signed agreement confirms the date.' } }
    answers.call = 0
    await edit()
    const draft = await f.wizard.get(id)
    const pending = await f.postWizard(id, 'work', { kind: 'frontier' })
    assert({
      given: 'an unanswered prediction, an option-specific check and an edit without leaving the overview',
      should: 'check the intended assumption once, retain its source and index, update the open record and hold advice',
      actual: [
        wrong.status,
        response.status,
        seen,
        questions?.map((q) => q.mine),
        repeated.status,
        draft.openText?.includes(answers.checks[1]!.evidence!),
        pending.status,
      ],
      expected: [409, 200, [belief], [true, false], 409, true, 409],
    })
  } finally {
    await f.dispose()
  }
})
