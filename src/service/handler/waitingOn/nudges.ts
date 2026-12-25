import type { MessageHost } from '#lib/messaging/send.ts'
import { createReplyService, type ReplyOptions } from '#lib/needsResponse/replies.ts'
import { nudgeEntry, nudgeInput, nudgeMeaning, prepareNudge } from '#lib/waitingOn/nudge.ts'
import { clockOr } from '#lib/waitingOn/run.ts'
import type { WaitingStore } from '#lib/waitingOn/store.ts'
import { stampOf } from '#lib/waitingOn/types.ts'
import type { WritingDraftStore } from '#lib/writingVoice/drafts.ts'
import { Instant, instantNow, type ZonedDateTime } from '#universal/dates/nbdt/mod.ts'
import type { WaitingSource } from './host.ts'

/** As much of the note as its step keeps. The whole of it is in the conversation. */
const NOTE_CHARS = 200

export interface NudgeOptions extends MessageHost {
  store: WaitingStore
  /** Where notes are kept while they are written, and what the owner's changes teach the writer */
  lessons: WritingDraftStore
  directory: string
  now: () => ZonedDateTime
  /** Test seams: production asks the shared writer, and the messengers for the conversation */
  write?: ReplyOptions['write']
  prepare?: ReplyOptions['prepare']
}

/** Notes to people who owe the owner something, written, reviewed and sent the way every reply is. */
export function createNudges(options: NudgeOptions): NonNullable<WaitingSource['nudge']> {
  const { store, lessons, now } = options
  const find = async (id: string) => (await store.read()).items.find((item) => item.id === id)
  const replies = createReplyService(
    {
      now: () => Instant.from(instantNow()),
      pending: async () => (await store.read()).items.flatMap((item) => nudgeEntry(item) ?? []),
      activity: async () => [],
      refresh: async () => undefined,
      delivered: async ({ id, source }, { draftId, revision }) => {
        const { versions } = await lessons.require(draftId)
        const words = versions.find(({ version }) => version === revision)?.text.slice(0, NOTE_CHARS)
        const at = stampOf(clockOr(now))
        await store.change((list) => ({
          ...list,
          items: list.items.map((item) =>
            item.id === id
              ? { ...item, hold: null, steps: [...item.steps, { kind: 'nudged', at, by: null, words, source }] }
              : item,
          ),
        }))
      },
    },
    {
      store: lessons,
      directory: options.directory,
      permissions: options.permissions,
      secrets: options.secrets,
      plan: async (entry) => {
        const item = await find(entry.id)
        const meaning = item ? nudgeMeaning(item) : entry.summary
        return { take: '', reason: '', meaning, category: 'review', waitingFor: '' }
      },
      input: nudgeInput,
      write: options.write,
      prepare: options.prepare ?? prepareNudge,
      // A note belongs to one version of the list's entry, so whatever came in since already makes it out of date.
      fresh: async () => true,
    },
  )
  return replies.run
}
