import { calendarInstant } from '#universal/dates/nbdt/mod.ts'

/**
 * What the sidebar says when Beeper chats stop saving: no sync has finished
 * for two hours, or a chat has gone unanswered that long. Shorter gaps stay
 * quiet, since the heartbeat tries every minute and Sky opens or restarts
 * Beeper on its own (restart.ts). Without this, a closed Beeper once meant a
 * day and a half with nothing saved and nothing said
 * (docs/2026-12-06-beeper-restarts-while-asleep.md).
 */

const STALL_MS = 2 * 3_600_000

export type BeeperNotice = { title: string; message: string }

/** "3 hours" or "2 days", for a gap of two hours or more */
function span(ms: number): string {
  const hours = Math.floor(ms / 3_600_000)
  return hours < 48 ? `${hours} hours` : `${Math.floor(hours / 24)} days`
}

export function beeperNotice(input: {
  nowMs: number
  /** When a sync last finished: the sync state's `lastRun.at`, absent before the first */
  lastFinished?: string
  /** Why the latest run did not finish; absent when it did */
  failure?: string
  /** The chats Beeper is leaving unanswered, from the latest finished run */
  stuck?: { chat: string; since: string }[]
}): BeeperNotice | null {
  if (input.failure) {
    // Before the first finished sync there is no gap to measure; the Beeper page shows what stands in the way.
    if (!input.lastFinished) return null
    const gap = input.nowMs - calendarInstant(input.lastFinished)
    if (gap < STALL_MS) return null
    return {
      title: 'Beeper sync paused',
      message: `No Beeper chats have been saved for ${span(gap)}. ${input.failure}`,
    }
  }
  const long = (input.stuck ?? []).filter((entry) => input.nowMs - calendarInstant(entry.since) >= STALL_MS)
  if (!long.length) return null
  const gap = Math.max(...long.map((entry) => input.nowMs - calendarInstant(entry.since)))
  return {
    title: long.length === 1 ? 'Beeper skipping a chat' : `Beeper skipping ${long.length} chats`,
    message:
      `Beeper Desktop stopped answering for ${long.map((entry) => entry.chat).join(', ')} ${span(gap)} ago, ` +
      'so new messages there are not saved. Your other chats still save, and Sky tries again every hour. ' +
      'Quit and reopen Beeper Desktop to clear it.',
  }
}
