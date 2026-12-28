import type { NeedsResponseTarget } from '#lib/needsResponse/types.ts'
import type { OutboxRecord } from '#lib/outbox/types.ts'
import type { ZonedDateTime } from '#universal/dates/nbdt/mod.ts'
import { sentence } from './rows.ts'
import type { Need } from './types.ts'
import { requestTime } from './when.ts'

/** The app a draft goes out from, as its messages are marked. */
const APP = { Slack: 'Slack', Email: 'Gmail', Beeper: 'Beeper' } as const

function sameConversation(draft: OutboxRecord['conversation']['target'], message: NeedsResponseTarget | null) {
  if (!draft || !message) return false
  if (draft.medium === 'Email') return message.medium === 'Email' && message.thread === draft.thread
  if (draft.medium === 'Beeper') return message.medium === 'Beeper' && message.chat === draft.chat
  const channel = /\/archives\/([^/]+)/.exec(draft.link)?.[1]
  return message.medium === 'Slack' && Boolean(channel) && message.link.includes(`/archives/${channel}/`)
}

/** Replies the Outbox prepared. A conversation that is already waiting on the page is not listed twice. */
export function outboxRows(items: OutboxRecord[], waiting: (NeedsResponseTarget | null)[], now: ZonedDateTime): Need[] {
  return items
    .filter(({ status, stale }) => status === 'needs_review' || status === 'placement_unknown' || stale)
    .filter(({ conversation }) => !waiting.some((target) => sameConversation(conversation.target, target)))
    .map(({ id, title, revision, conversation, updated, created }) => ({
      id: `outbox:${id}`,
      time: requestTime('Draft updated', updated || created, now),
      version: revision,
      kind: 'review',
      via: conversation.target ? APP[conversation.target.medium] : 'chat',
      line: sentence(`Sky has a reply ready: ${title.replace(/[.\s]+$/, '')}.`, { linkOf: () => null }),
      urgent: false,
      type: 'page',
      href: `/outbox/${encodeURIComponent(id)}`,
    }))
}
