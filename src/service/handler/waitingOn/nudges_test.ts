import { versionOf } from '#lib/waitingOn/nudge.ts'
import { owed } from '#lib/waitingOn/testHelpers.ts'
import { assert, test } from '#test'
import { ZonedDateTime } from '#universal/dates/nbdt/mod.ts'
import { waitingFixture } from './testHelpers.ts'

test('createNudges() sends a note only after the owner has seen it', async () => {
  const item = owed({ hold: '2026-01-14' })
  const note = 'Hi Jane, how is the NDA coming along?'
  const { store, nudge, written, sent, dispose } = await waitingFixture(
    [item],
    new ZonedDateTime('2026-01-13 09:41', 'UTC'),
    note,
  )
  try {
    const version = versionOf(item)
    const opened = await nudge(item.id, version, { action: 'open' })
    const composed = await nudge(item.id, version, { action: 'compose' })
    const { id: draftId, revision } = composed.draft!
    const { approval } = await nudge(item.id, version, { action: 'review', draftId, revision })
    const before = [sent.length, (await store.read()).items[0]!.steps.length]
    await nudge(item.id, version, { action: 'send', approvalId: approval!.approvalId })
    const [after] = (await store.read()).items
    assert({
      given: 'something owed',
      should: 'write the note, show it, and send nothing yet',
      actual: [opened.draft, written.length, written[0]!.includes('the signed NDA'), before],
      expected: [undefined, 1, true, [0, 2]],
    })
    assert({
      given: 'the owner’s go',
      should: 'send it once, and remember what was asked and when',
      actual: [sent, after!.steps.at(-1), after!.hold, after!.state],
      expected: [
        [['Jane Doe', note]],
        { kind: 'nudged', at: '2026-01-13 09:41', by: null, words: note, source: 'Slack' },
        null,
        'open',
      ],
    })
    assert({
      given: 'a page from before the note went out',
      should: 'refuse to write another',
      actual: await nudge(item.id, version, { action: 'open' }).catch((error: Error) =>
        error.message.includes('Nothing was sent.'),
      ),
      expected: true,
    })
  } finally {
    await dispose()
  }
})
