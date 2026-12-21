import { readFile } from 'node:fs/promises'
import * as path from 'node:path'
import type { DecidingAnswers } from '#lib/decisionWizard/answers.ts'
import type { DecisionFacts } from '#lib/decisionWizard/guidance.ts'
import { SAMPLE_TODAY } from '#lib/decisionWizard/testHelpers.ts'
import { assert, test } from '#test'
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
    const url = `/decisions/wizard/${id}`
    const answers: DecidingAnswers = {
      frame: 1,
      options: [0, 1, 2],
      wants: [0],
      instinct: 1,
      sealed: true,
      sacrifice: 'Delay new hiring.',
    }
    const progress = (step: string) => f.post(url + '/progress', { step, answers, now: true })
    const work = async (body: unknown) => {
      const response = await f.post(url + '/work', body)
      if (!response.ok) throw new Error(await response.text())
      return f.settled(id)
    }
    const initial = await (await progress('trade')).json()
    const current = await (await f.app.request(url)).json()
    delete answers.instinct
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
      expected: ['check:0', true, 'answer', 'No openings until November.', false, false, false],
    })
    answers.final = 'switch'
    answers.firstStep = { 1: null }
    await progress('record')
    answers.checks[0]!.evidence = 'No openings until December.'
    await progress('record')
    const stale = await f.post(url + '/save', {})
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
        record.includes('## Independent assessment'),
      ],
      expected: [409, 409, 3, 'No openings until December.', '2030-06-18 07:45', true, true, true, true],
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
