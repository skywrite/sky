import { readFile, writeFile } from 'node:fs/promises'
import * as path from 'node:path'
import { type reviewCalls, reviewPrompt } from '#lib/decisionWizard/think.ts'
import { setUserSpeakerLabel } from '#shared/models/Chat/document/mod.ts'
import { dayActionDir, dayDir, dayFile, readDay } from '#shared/nbfs/mod.ts'
import { assert, test } from '#test'
import { REVIEW_DAY, REVIEW_TODAY, reviewFixture } from '../day/review/testFixture.ts'
import { DecisionReview } from './decisionReview.ts'
import { futureFixture } from './testHelpers.ts'

const quote = 'I signed up for the city race.'
const meeting = path.join('time', dayActionDir('meeting', REVIEW_DAY), 'Team.md')
const call = {
  name: 'Which-Race',
  decision: 'Enter the city race.',
  when: REVIEW_DAY,
  why: '',
  sources: [{ source: 0, quote }],
}
const assess: typeof reviewCalls = async () => ({ calls: [call] })
const confirm = '/decision/Which-Race/confirm'

async function settled(review: DecisionReview) {
  for (let attempt = 0; attempt < 200; attempt++) {
    const state = await review.view()
    if (!state.checking) return state
    await Bun.sleep(5)
  }
  throw new Error('The decision check did not finish.')
}

test('Day review proposes a cited decision once and waits for explicit confirmation', async () => {
  setUserSpeakerLabel('Jane')
  let checked = 0
  let kinds: string[] = []
  let prompt = ''
  const f = await futureFixture({
    assess: async (today, questions, sources) => {
      checked++
      kinds = sources.map((s) => s.kind).sort()
      prompt = await reviewPrompt(today, questions, sources)
      return { calls: [{ ...call, sources: [{ source: sources.findIndex((s) => s.kind === 'Chat'), quote }] }] }
    },
  })
  const day = await reviewFixture({ decisions: f.review })
  try {
    const { put } = f.tracking
    await put(
      path.join('time', dayFile('2030-03-02')),
      '# 2030-03-02\n\n## Personal Complete\n\n- 09:00 > decisions/Which-Race -> Identified | Which race to enter\n',
    )
    await put(meeting, 'We discussed the race.')
    await put(
      path.join('time', dayActionDir('message', REVIEW_DAY), 'Note.md'),
      '---\nfrom: Jane\n---\nThe city race has a flat course.',
    )
    await put(path.join('time', dayDir(REVIEW_DAY), 'journal', 'Run.md'), 'Training for the race.')
    await put(path.join('time', dayDir('2030-06-04'), 'journal', 'Old.md'), 'Earlier race decision.')
    await put(path.join('time', dayDir(REVIEW_DAY), 'journal', 'Other.md'), 'Unrelated note.')
    await put(
      path.join('time', dayActionDir('chat', REVIEW_DAY), 'Running.md'),
      '# Running\n\n## Conversation\n\n### 2030-06-17 09:30 - **Jane**\n\n' +
        quote +
        '\n\n### 2030-06-17 09:31 - **Sky**\n\nI recommend the mountain race.\n',
    )
    const before = await f.store.decision(call.name)
    await day.post(REVIEW_DAY + '/open')
    const result = await settled(f.review)
    const response = await day.post(REVIEW_DAY + '/open')
    await settled(f.review)
    const count = (await day.view()).decisionsToConfirm
    const source = result.suggestions[0]?.sources[0]
    assert({
      given: 'two visits to Day Review with recent evidence from four kinds of notes',
      should:
        'check only once, exclude old, unrelated and assistant text, and show a proposal without changing the file',
      actual: [
        response.status,
        count,
        checked,
        result.error,
        kinds,
        prompt.includes(quote),
        /mountain race|Earlier race|Unrelated note/.test(prompt),
        source?.kind,
        source?.quote,
        (await f.store.decision(call.name)).decision.state,
      ],
      expected: [
        200,
        1,
        1,
        null,
        ['Chat', 'Journal', 'Meeting', 'Message'],
        true,
        false,
        'Chat',
        quote,
        before.decision.state,
      ],
    })
    const id = result.suggestions[0]!.id
    const recorded = await f.post(confirm, { id, decision: 'Unexpected edit' })
    const detail = (await f.store.decision(call.name)).decision
    const text = await readFile(path.join(f.root, detail.file), 'utf8')
    const logged = (await readDay(REVIEW_DAY, f.store.dirs.timeDir)).lists.find((list) =>
      list.items.some((item) => item.includes('decisions/Which-Race -> Decided')),
    )
    assert({
      given: 'a confirmed suggestion and a repeated click',
      should: 'file only the proposal on its own day and clear both the list and Day Review',
      actual: [
        recorded.status,
        detail.state,
        detail.since,
        logged?.title,
        text.includes(call.decision),
        text.includes('Unexpected edit'),
        (await day.view()).decisionsToConfirm,
        (await f.post(confirm, { id })).status,
      ],
      expected: [200, 'decided', REVIEW_DAY, 'Personal Complete', true, false, 0, 409],
    })
  } finally {
    await day.dispose()
    await f.dispose()
  }
})

test('A suggestion needs a real open decision, a plausible date and an exact quote still in the source', async () => {
  const f = await futureFixture({
    assess: async () => ({
      calls: [
        { ...call, name: 'Other' },
        { ...call, when: '2030-02-28' },
        { ...call, when: REVIEW_TODAY },
        { ...call, sources: [{ source: 5, quote }] },
        { ...call, sources: [{ source: 0, quote: 'I chose the trail race.' }] },
        { ...call, decision: 'The verified call.' },
      ],
    }),
  })
  try {
    const file = await f.tracking.put(meeting, quote)
    await f.post('/decisions/check', {})
    const { suggestions } = await settled(f.review)
    await writeFile(file, 'The call is still open.')
    const result = await f.post(confirm, { id: suggestions[0]?.id })
    assert({
      given: 'unverifiable model output and a changed source after a check',
      should: 'reject invalid calls and prevent an outdated confirmation from closing the decision',
      actual: [suggestions.map((s) => s.decision), result.status, (await f.store.decision(call.name)).decision.state],
      expected: [['The verified call.'], 409, 'open'],
    })
  } finally {
    await f.dispose()
  }
})

test('Still deciding survives reopening and the next check until there is newer evidence', async () => {
  const f = await futureFixture({ assess })
  try {
    await f.tracking.put(meeting, quote)
    await f.review.check()
    const { id } = (await settled(f.review)).suggestions[0]!
    const result = await f.post('/decision/Which-Race/dismiss', { id })
    const fresh = new DecisionReview(f.store, assess)
    await fresh.check(true)
    const earlier = await settled(fresh)
    await f.tracking.put(path.join('time', dayActionDir('meeting', REVIEW_TODAY), 'Next.md'), quote)
    await fresh.check(true)
    const newer = await settled(fresh)
    assert({
      given: 'a dismissed suggestion after restart, first with the same notes, then with a later meeting',
      should: 'leave the decision open and show only a fresh suggestion',
      actual: [
        result.status,
        (await f.post(confirm, { id })).status,
        earlier.suggestions.length,
        newer.suggestions[0]?.sources[0]?.day,
        (await f.store.decision(call.name)).decision.state,
      ],
      expected: [200, 409, 0, REVIEW_TODAY, 'open'],
    })
  } finally {
    await f.dispose()
  }
})

test('With no evidence or no model, recording a decision still works', async () => {
  let attempts = 0
  const f = await futureFixture({
    assess: async () => {
      attempts++
      throw new Error('No model available')
    },
  })
  try {
    await f.review.check()
    const empty = await settled(f.review)
    await f.tracking.put(meeting, quote)
    await f.review.check(true)
    const failed = await settled(f.review)
    const { decision } = await f.store.decision(call.name)
    const result = await f.post('/decision/Which-Race/decide', { ...call, revision: decision.revision })
    assert({
      given: 'a notebook without relevant evidence, then a model failure',
      should: 'skip the empty request, explain the failure and allow a manual save',
      actual: [empty.error, attempts, !!failed.error, result.status],
      expected: [null, 1, true, 200],
    })
  } finally {
    await f.dispose()
  }
})
