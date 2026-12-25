import * as path from 'node:path'
import { SendPermissions } from '#lib/messaging/permissions.ts'
import { TestSecretsProvider } from '#lib/secrets/TestSecretsProvider.ts'
import { createWaitingStore } from '#lib/waitingOn/store.ts'
import type { WaitingItem } from '#lib/waitingOn/types.ts'
import { currentDraftVersion } from '#lib/writingVoice/draftTypes.ts'
import { voiceFixture } from '#lib/writingVoice/testHelpers.ts'
import { instantNow, type ZonedDateTime } from '#universal/dates/nbdt/mod.ts'
import { createNudges } from './nudges.ts'

/** A list just checked, and notes that a script writes and nobody receives. */
export async function waitingFixture(items: WaitingItem[], now: ZonedDateTime, note: string) {
  const { root, drafts, dispose } = await voiceFixture({
    question: async ({ original, revised }) => ({
      before: original,
      after: revised,
      question: 'Why?',
      options: ['Shorter.', 'Warmer.'],
    }),
    draft: async () => ({ draft: '' }),
  })
  const store = createWaitingStore(path.join(root, 'waiting-on', 'list.json'))
  const checked = instantNow()
  await store.change((list) => ({ ...list, items, checked, tried: checked }))
  /** What the writer was asked to say, and what went out to whom */
  const written: string[] = []
  const sent: [to: string, text: string][] = []
  const nudge = createNudges({
    store,
    lessons: drafts,
    directory: path.join(root, 'notes'),
    permissions: new SendPermissions(root),
    secrets: new TestSecretsProvider(),
    now: () => now,
    write: async (_store, { meaning }) => {
      written.push(meaning)
      return { draft: note, agentModel: { model: 'Mock writer' } }
    },
    prepare: async (host, { senderName }, id) => {
      const draft = (await host.find(id))!
      const { text } = currentDraftVersion(draft)
      let saved = id
      return {
        review: {
          provider: 'slack',
          workspace: 'https://example.slack.com',
          targetId: 'U111',
          label: senderName,
          sender: 'Sam Owner',
          senderId: 'U222',
          text,
        },
        draftId: () => saved,
        send: async () => {
          if (draft.unsaved) {
            saved = (await host.store.adopt(draft)).id
            await host.link(saved, 1)
          }
          sent.push([senderName, text])
          return { url: 'https://example.slack.com/archives/D111/p1768297260000100' }
        },
      }
    },
  })
  return { store, nudge, written, sent, dispose }
}
