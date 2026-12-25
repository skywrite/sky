import type { CaptureResponse } from '#lib/workstreams/captureTypes.ts'
import { assert, test } from '#test'
import {
  applyBrief,
  canReviewDraft,
  changeRequest,
  interviewRequest,
  manualBrief,
  projectInput,
  startDraft,
} from './captureWizard.ts'
const request = startDraft('Launch the Atlas pilot this week.')
const ready: CaptureResponse = {
  title: 'Atlas pilot',
  outcome: request.intent,
  suggestedOutcome: 'Ten readers try the guide.',
  understanding: 'A pilot was agreed.',
  goals: ['Recruit ten readers'],
  actions: ['Prepare the guide'],
  decisions: ['Which trail?'],
  purpose: 'Include Atlas pilot feedback.',
  horizon: 'this-week',
  horizonLabel: 'This week',
  question: null,
  sources: [
    {
      id: 'guide',
      path: 'library/Guide.md',
      label: 'Guide',
      revision: 'a'.repeat(64),
      quote: 'pilot',
      reason: 'Defines the pilot.',
    },
  ],
  contextLimited: false,
}
test('the brief becomes a project even when due this week', () => {
  const next = applyBrief(request, interviewRequest(request), ready)
  const body = projectInput(next)
  assert({
    given: 'a short project with a goal, a decision and evidence',
    should: 'keep its identity, actions, timing and private evidence',
    actual: [
      body.requestId,
      body.intent,
      body.notes,
      body.goals.map((g) => g.title),
      body.activities.map((a) => a.kind),
      body.documents.findings?.map((f) => f.id),
      body.sources,
    ],
    expected: [
      request.requestId,
      request.intent,
      'Timing: This week',
      ['Recruit ten readers'],
      ['action', 'decision'],
      ['library/Guide.md'],
      [],
    ],
  })
})
test('corrections and exclusions survive later turns', () => {
  const next = applyBrief(
    {
      ...request,
      edited: ['title', 'goals', 'purpose'],
      goals: ['Keep this goal'],
      title: 'My title',
      documents: { ...request.documents, purpose: 'Readership', exclude: ['library/Guide.md'] },
    },
    interviewRequest(request),
    ready,
  )
  const body = projectInput(next)
  assert({
    given: 'manual edits and an excluded source proposed again by Sky',
    should: 'prefer the owner',
    actual: [body.title, body.goals[0]?.title, body.documents.purpose, body.sources, body.documents.findings],
    expected: ['My title', 'Keep this goal', 'Readership', [], []],
  })
})
test('a completed interview offers documents before review and consults a changed selection', () => {
  const next = applyBrief(request, interviewRequest(request), ready)
  const changed = { ...next, documentsChanged: true, documents: { ...next.documents, include: ['library/Updates.md'] } }
  const final = applyBrief(changed, interviewRequest(changed, true), ready)
  assert({
    given: 'a draft with no outstanding questions, then an extra document',
    should: 'allow direct review only while the current selection matches the prepared brief',
    actual: [
      canReviewDraft(request),
      next.step,
      canReviewDraft(next),
      canReviewDraft(changed),
      final.step,
      final.documentsChanged,
      final.documents.include,
    ],
    expected: [false, 'conversation', true, false, 'review', undefined, ['library/Updates.md']],
  })
})
test('review brief includes a pending answer and selected collections', () => {
  const first = applyBrief(request, interviewRequest(request), {
    ...ready,
    question: { field: 'situation', prompt: 'What changed?', choices: [] },
  })
  const input = interviewRequest(
    { ...first, answer: 'The route is ready.', documents: { ...first.documents, children: ['atlas'] } },
    true,
  )
  assert({
    given: 'a clarification still in the composer',
    should: 'ask for one final brief with the new context and no grants',
    actual: [
      input.finish,
      input.answers[0]?.answer,
      input.documents?.children,
      projectInput(manualBrief(request)).sky.mode,
    ],
    expected: [true, 'The route is ready.', ['atlas'], 'off'],
  })
})
test('changing the request removes old conclusions and preserves direct inputs', () => {
  const first = applyBrief(request, interviewRequest(request), ready)
  const revised = {
    ...first,
    edited: ['title'],
    title: 'My guide',
    documents: { ...first.documents, include: ['library/Guide.md'] },
  }
  const next = { ...revised, ...changeRequest(revised, 'Revise the trail map.') }
  assert({
    given: 'a pinned document and a corrected title',
    should: 'pin only selections and drop generated claims, findings and search instructions on a new request',
    actual: [
      projectInput(revised).sources[0]?.sensitive,
      next.title,
      next.outcome,
      next.documents.include,
      next.documents.findings,
      next.documents.purpose,
      next.response,
    ],
    expected: [true, 'My guide', '', ['library/Guide.md'], undefined, undefined, undefined],
  })
})
