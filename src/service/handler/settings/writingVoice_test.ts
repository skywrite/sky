import { Hono } from 'hono'
import { parseEditId } from '#lib/writingVoice/draftEdits.ts'
import { SAMPLE, voiceFixture } from '#lib/writingVoice/testHelpers.ts'
import { assert, test } from '#test'
import { createWritingVoiceRoutes } from './writingVoice.ts'

test('Writing voice HTTP saves the pair, offers two choices, and preserves a custom answer', async () => {
  const f = await voiceFixture()
  try {
    const app = new Hono().route('/voice', createWritingVoiceRoutes(f.drafts))
    const created = await app.request('/voice/edits', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(SAMPLE),
    })
    const { edit: example } = await created.json()
    const answered = await app.request(`/voice/edits/${encodeURIComponent(example.id)}/answer`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ revision: example.revision, text: 'Only for short status emails.' }),
    })
    const { edit: learned } = await answered.json()
    const status = await app.request('/voice')
    const draft = await f.drafts.require(parseEditId(example.id).draftId)
    assert({
      given: 'a revision submitted through Settings and a custom reason',
      should: 'persist one draft holding the pair and the confirmed scoped learning',
      actual: [
        created.status,
        answered.status,
        status.status,
        example.question.options.length,
        draft.source,
        draft.versions.map((version) => version.text),
        learned.answer,
        learned.lesson.scope,
        ((await status.json()) as { edits: unknown[] }).edits.length,
      ],
      expected: [
        200,
        200,
        200,
        2,
        'settings',
        [SAMPLE.original, SAMPLE.revised],
        'Only for short status emails.',
        'Email',
        1,
      ],
    })
    const stale = await app.request(`/voice/edits/${encodeURIComponent(example.id)}/answer`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ revision: example.revision, option: 0 }),
    })
    assert({
      given: 'another tab answering an older revision',
      should: 'report the conflict',
      actual: stale.status,
      expected: 409,
    })
  } finally {
    await f.dispose()
  }
})

test('Writing voice HTTP rejects cross-origin writes and ambiguous answers', async () => {
  const f = await voiceFixture()
  try {
    const app = createWritingVoiceRoutes(f.drafts)
    const rejected = await app.request('http://localhost/edits', {
      method: 'POST',
      headers: { Origin: 'https://example.com', 'Content-Type': 'application/json' },
      body: JSON.stringify(SAMPLE),
    })
    const example = await f.edited()
    const ambiguous = await app.request(`/edits/${encodeURIComponent(example.id)}/answer`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ revision: example.revision, option: 0, text: 'A different reason.' }),
    })
    assert({
      given: 'a foreign origin and an answer containing both modes',
      should: 'write neither request',
      actual: [rejected.status, ambiguous.status, (await f.learning.get(example.id)).answer, await f.drafts.ids()],
      expected: [403, 400, undefined, [parseEditId(example.id).draftId]],
    })
  } finally {
    await f.dispose()
  }
})

test('Writing voice HTTP supports skipping, restoring, and editing lessons with revision checks', async () => {
  const f = await voiceFixture()
  try {
    const app = createWritingVoiceRoutes(f.drafts)
    const example = await f.edited()
    const dismissRes = await app.request(`/edits/${encodeURIComponent(example.id)}/dismiss`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ revision: example.revision }),
    })
    const { edit: skipped } = await dismissRes.json()
    const restoreRes = await app.request(`/edits/${encodeURIComponent(example.id)}/restore`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ revision: skipped.revision }),
    })
    const { edit: restored } = await restoreRes.json()
    const answered = await f.learning.answer(example.id, restored.revision, { option: 0 })
    const invalidLesson = await app.request(`/edits/${encodeURIComponent(example.id)}/lesson`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ revision: answered.revision, text: '   ', scope: 'Email' }),
    })
    const updatedRes = await app.request(`/edits/${encodeURIComponent(example.id)}/lesson`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        revision: answered.revision,
        text: 'Lead with the request in short status emails.',
        scope: 'Status emails',
      }),
    })
    const { edit: updated } = await updatedRes.json()
    const staleDismiss = await app.request(`/edits/${encodeURIComponent(example.id)}/dismiss`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ revision: answered.revision }),
    })
    assert({
      given: 'dismiss, restore, invalid lesson, valid lesson edit, and stale dismiss requests',
      should: 'update learning state cleanly and reject invalid or stale mutations',
      actual: [
        dismissRes.status,
        skipped.dismissed,
        restoreRes.status,
        restored.dismissed,
        invalidLesson.status,
        updatedRes.status,
        updated.lesson,
        staleDismiss.status,
      ],
      expected: [
        200,
        true,
        200,
        undefined,
        400,
        200,
        { text: 'Lead with the request in short status emails.', scope: 'Status emails' },
        409,
      ],
    })
  } finally {
    await f.dispose()
  }
})

test('Writing voice HTTP supports merge preview, reviewed compaction, and rule seeding from pasted or sent samples', async () => {
  const f = await voiceFixture()
  try {
    let sentSamples: Array<{ medium: 'Email' | 'Slack'; text: string }> = [
      { medium: 'Email', text: 'Hi Maya, can we push Thursday’s Atlas review to Tuesday at 2pm? Thanks, Alex' },
    ]
    const app = createWritingVoiceRoutes(f.drafts, {
      fetchSentSamples: async () => ({
        samples: sentSamples,
        sources: sentSamples.length ? ['Gmail'] : [],
      }),
    })

    const example = await f.edited()
    await f.learning.answer(example.id, example.revision, { option: 0 })
    const previewRes = await app.request('/compact/preview', { method: 'POST' })
    const preview = await previewRes.json()
    const compactRes = await app.request('/compact', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(preview),
    })
    const compactBody = await compactRes.json()

    const pastedSeedRes = await app.request('/seed', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        samples: [{ medium: 'Slack', text: 'Load tests passed at 5k req/s — clear for Thursday deploy.' }],
      }),
    })
    const pastedSeed = await pastedSeedRes.json()

    const sentSeedRes = await app.request('/seed', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ fromSent: true }),
    })
    const sentSeed = await sentSeedRes.json()

    sentSamples = []
    const emptySentRes = await app.request('/seed', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ fromSent: true }),
    })

    assert({
      given: 'preview + reviewed compact, pasted seed, sent-message seed, and empty sent-message seed requests',
      should:
        'apply the previewed compaction cleanly, return seeded rules with source metadata, and report empty sent history',
      actual: [
        previewRes.status,
        preview.lessons.length,
        compactRes.status,
        compactBody.compacted,
        pastedSeedRes.status,
        pastedSeed.rules.length,
        sentSeedRes.status,
        sentSeed.sources,
        emptySentRes.status,
      ],
      expected: [200, 1, 200, 1, 200, 1, 200, ['Gmail'], 400],
    })
  } finally {
    await f.dispose()
  }
})

test('Writing voice HTTP supports organizing rules, reading version history, and restoring snapshots', async () => {
  const f = await voiceFixture()
  try {
    const app = createWritingVoiceRoutes(f.drafts)
    const initial = await f.store.rules()
    await f.store.saveRules(`${initial.text.trimEnd()}\n\n- **Email openings:** Lead with the ask.\n`, initial.revision)

    const organizeRes = await app.request('/organize', { method: 'POST' })
    const plan = await organizeRes.json()
    const applyRes = await app.request('/rules', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        text: plan.proposedText,
        revision: plan.rulesRevision,
        source: 'organized',
        title: plan.title,
        summary: plan.summary,
      }),
    })
    const saved = await applyRes.json()

    const historyRes = await app.request('/history')
    const { versions } = await historyRes.json()

    const restoreMissing = await app.request('/history/v99/restore', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ revision: saved.revision }),
    })
    const restoreRes = await app.request('/history/v2/restore', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ revision: saved.revision }),
    })
    const restored = await restoreRes.json()

    assert({
      given: 'organize preview, metadata-annotated rules save, history fetch, missing restore, and valid restore',
      should: 'serve organized sections, record rich history entries, and restore earlier versions safely',
      actual: [
        organizeRes.status,
        plan.sections.length >= 1,
        applyRes.status,
        historyRes.status,
        versions.map((v: { id: string; source: string }) => [v.id, v.source]),
        restoreMissing.status,
        restoreRes.status,
        restored.version.id,
        restored.version.source,
      ],
      expected: [
        200,
        true,
        200,
        200,
        [
          ['v3', 'organized'],
          ['v2', 'manual'],
          ['v1', 'initial'],
        ],
        404,
        200,
        'v4',
        'restored',
      ],
    })
  } finally {
    await f.dispose()
  }
})
