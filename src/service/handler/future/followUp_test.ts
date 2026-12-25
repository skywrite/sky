import { decisionOfStep } from '#commands/all/decisions/lib/firstStep.ts'
import type { DecidingAnswers } from '#lib/decisionWizard/answers.ts'
import { nextQuestion } from '#lib/decisionWizard/flow.ts'
import { linkedAssumption } from '#lib/decisionWizard/followUp.ts'
import type { WizardSession } from '#lib/decisionWizard/session.ts'
import { TRACKING_TODAY } from '#lib/tracking/testHelpers.ts'
import { dayActionDir } from '#shared/nbfs/mod.ts'
import { assert, test } from '#test'
import { ownQuestion } from './guidance.ts'
import { futureFixture } from './testHelpers.ts'

const belief = 'The pilot has funding.'
const task = 'Check the [pilot] budget.\nAsk for approval.'
const quote = 'Funding for the pilot was approved.'
const evidence = 'I am waiting for written confirmation.'
const unexpected = async () => {
  throw new Error('Unexpected model request')
}

async function prepared(f: Awaited<ReturnType<typeof futureFixture>>) {
  const { id } = await f.wizard.start({ statement: 'Who should lead sales?', decided: false })
  await f.settled(id)
  const answers: DecidingAnswers = {
    frame: 1,
    options: [0, 1],
    wants: [0],
    instinct: 1,
    sealed: true,
    sacrifice: 'Delay hiring.',
  }
  await f.wizard.progress(id, { answers, step: 'overview' })
  await f.wizard.work(id, { kind: 'manual', inquiry: { kind: 'verification', belief, option: null, impact: '' } })
  answers.checks = { 0: { estimates: [], result: 'open', relevance: 'decision', evidence, followUp: task } }
  const run = await f.wizard.progress(id, { answers, step: 'overview' })
  return { id, name: run.open!, answers, revision: run.revision }
}

function question(run: WizardSession) {
  if (run.plan?.kind !== 'deciding' || !run.plan.guide) throw new Error('Expected a guided decision')
  return run.plan.guide.questions[0]!
}

test('A verification to-do is one linked item even across retries and stale tabs', async () => {
  const f = await futureFixture({ guidance: { investigate: unexpected, assess: unexpected } })
  try {
    const { id, name, revision, answers } = await prepared(f)
    const create = { kind: 'todo', at: 0 }
    const first = await f.postWizard(id, 'follow-up', create)
    const stale = await f.post('/decisions/wizard/' + id + '/follow-up', { ...create, revision })
    const retry = await f.postWizard(id, 'follow-up', create)
    const invalid = await f.postWizard(id, 'follow-up', { ...create, at: 12 })
    const text = f.items[0]!.task
    const run = await f.wizard.get(id)
    const q = question(run)
    const resolved = { ...answers, checks: { 0: { ...answers.checks![0]!, result: 'confirmed' } } }
    await f.wizard.progress(id, { answers: resolved, step: 'overview' })
    await f.wizard.verificationChanged(name, 0, TRACKING_TODAY, true)
    const closed = await f.postWizard(id, 'work', { kind: 'recheck', at: 0 })
    const after = await f.wizard.get(id)
    assert({
      given: 'two tabs, a retry, a multi-line task and a later completion after resolution',
      should: 'link one safely formatted verification to the same question and leave first-action timing alone',
      actual: [
        first.status,
        stale.status,
        retry.status,
        invalid.status,
        closed.status,
        f.items.length,
        f.items[0]!.category,
        q.todo?.day,
        linkedAssumption(text),
        decisionOfStep(text),
        text.includes('\n'),
        text.includes('(pilot)'),
        question(after).todo?.completed,
        after.work,
        nextQuestion(after).reviewAt,
      ],
      expected: [
        200,
        409,
        200,
        409,
        409,
        1,
        'Professional',
        TRACKING_TODAY,
        { name, at: 0 },
        null,
        false,
        true,
        TRACKING_TODAY,
        undefined,
        undefined,
      ],
    })
  } finally {
    await f.dispose()
  }
})

test('Day Review returns a linked decision only for new, supported evidence', async () => {
  let supported = false
  let monitored = ''
  const f = await futureFixture({
    guidance: { investigate: unexpected, assess: unexpected },
    async assess(_day, questions, passages) {
      const tracked = questions.find((q) => q.checks?.length)!
      monitored = JSON.stringify(tracked.checks)
      const source = passages.findIndex((p) => p.text.includes(quote))
      const citation = { source, quote: supported ? quote : 'Unverified funding claim.' }
      return {
        calls: [],
        findings: [
          { name: tracked.name, at: 0, sources: [citation] },
          { name: tracked.name, at: 12, sources: [{ source, quote }] },
        ],
      }
    },
  })
  try {
    const { id, name } = await prepared(f)
    await f.postWizard(id, 'follow-up', { kind: 'todo', at: 0 })
    const meeting = 'time/' + dayActionDir('meeting', TRACKING_TODAY) + '/Atlas.md'
    await f.tracking.put(meeting, quote)
    const review = async () => {
      await f.review.check(true)
      for (let n = 0; n < 200 && (await f.review.view()).checking; n++) await Bun.sleep(5)
      return f.wizard.get(id)
    }
    const unsupported = await review()
    supported = true
    const updated = await review()
    const acknowledgement = await f.postWizard(id, 'follow-up', { kind: 'reviewed', at: 0 })
    const repeated = await review()
    const q = question(updated)
    const blocked = await f.postWizard(id, 'work', { kind: 'frontier' })
    assert({
      given: 'an invented quote, a new meeting, then a repeated citation after review',
      should:
        'surface the verified quote exactly once, preserving the person’s open question, evidence and decision gate',
      actual: [
        (await f.review.view()).error,
        monitored.includes(belief),
        monitored.includes('instinct'),
        question(unsupported).sources,
        nextQuestion(updated),
        q.mine,
        q.sources.map((s) => s.quote),
        (updated.answers as DecidingAnswers).checks?.[0]?.evidence,
        acknowledgement.status,
        question(repeated).sources.length,
        nextQuestion(repeated).reviewAt,
        blocked.status,
        (await f.store.decision(name)).decision.state,
      ],
      expected: [
        null,
        true,
        false,
        [],
        { next: 'New evidence · ' + belief, reviewAt: 0 },
        true,
        [quote],
        evidence,
        200,
        1,
        undefined,
        409,
        'open',
      ],
    })
  } finally {
    await f.dispose()
  }
})

test('Checking again revisits the same question after failure, and completion never decides it', async () => {
  let searches = 0
  const f = await futureFixture({
    guidance: {
      async investigate(facts, inquiry) {
        if (!inquiry?.recheck || inquiry.belief !== belief || JSON.stringify(facts).includes('instinct'))
          return unexpected()
        if (++searches === 1) throw new Error('Notebook temporarily unavailable')
        return ownQuestion(inquiry)
      },
      assess: unexpected,
    },
  })
  try {
    const { id, name } = await prepared(f)
    await f.postWizard(id, 'follow-up', { kind: 'todo', at: 0 })
    await f.wizard.verificationChanged(name, 0, TRACKING_TODAY, true)
    const failed = await f.settled(id)
    await f.wizard.verificationChanged(name, 0, TRACKING_TODAY, true)
    await f.postWizard(id, 'work', { kind: failed.work?.kind, at: failed.work?.at })
    const searched = await f.settled(id)
    await f.wizard.verificationChanged(name, 0, TRACKING_TODAY, false)
    const reopened = await f.wizard.get(id)
    assert({
      given: 'a failed search, a duplicate completion, a retry without new evidence, and an undo',
      should: 'keep the action and the verification independent through retry and undo',
      actual: [
        failed.work?.error?.includes('temporarily unavailable'),
        searches,
        question(searched).research?.added,
        nextQuestion(searched),
        question(reopened).todo?.completed,
        nextQuestion(reopened).reviewAt,
        (reopened.answers as DecidingAnswers).checks?.[0]?.result,
      ],
      expected: [true, 2, 0, { next: 'To-do completed · ' + belief, reviewAt: 0 }, undefined, undefined, 'open'],
    })
  } finally {
    await f.dispose()
  }
})

test('A new source invalidates advice while identical rechecks preserve it', async () => {
  let passage = quote
  const f = await futureFixture({
    guidance: {
      async investigate(_facts, inquiry) {
        return {
          ...ownQuestion(inquiry!),
          sources: [{ kind: 'Document', file: 'projects/Atlas.md', day: null, quote: passage }],
        }
      },
      async assess() {
        return { pick: 1, why: 'Wait.', risk: 'Delay', reconsider: 'If funded', firstStep: 'Ask the team.' }
      },
    },
  })
  try {
    const { id, answers } = await prepared(f)
    answers.checks![0]!.relevance = 'unsure'
    answers.call = 0
    await f.wizard.progress(id, { answers, step: 'call' })
    const search = async () => {
      await f.postWizard(id, 'work', { kind: 'recheck', at: 0 })
      return f.settled(id)
    }
    await search()
    await f.postWizard(id, 'follow-up', { kind: 'reviewed', at: 0 })
    await f.wizard.progress(id, { answers, step: 'call' })
    await f.postWizard(id, 'work', { kind: 'frontier' })
    await f.settled(id)
    const unchanged = await search()
    passage = 'We retract the statement “' + quote + '”'
    const changed = await search()
    const advice = (run: WizardSession) => run.plan?.kind === 'deciding' && run.plan.guide?.assessment?.pick
    assert({
      given: 'the same passage and then a correction containing the original wording',
      should: 'retire stale advice only for the correction, retaining both sources and the independent answer',
      actual: [
        advice(unchanged),
        advice(changed),
        question(changed).sources.map((s) => s.quote),
        (changed.answers as DecidingAnswers).beforeAssessment,
        (changed.answers as DecidingAnswers).checks?.[0]?.evidence,
      ],
      expected: [1, undefined, [passage, quote], 0, evidence],
    })
  } finally {
    await f.dispose()
  }
})
