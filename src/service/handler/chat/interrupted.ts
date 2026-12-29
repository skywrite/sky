/**
 * A thread the service went down answering.
 *
 * The crash snapshot is written as a turn begins, so a service that died
 * before the reply came leaves a conversation ending on the person's
 * message. That message is kept apart from the conversation the session
 * picks up — the model never sees an unanswered turn, and a resend is a
 * fresh turn rather than a merge — and goes to the page as what the thread
 * was asked, with the way to send it again.
 */

import { replyBackgroundPrefix } from '#lib/needsResponse/replyChat.ts'
import type { ResumeSession } from '#shared/models/Chat/ChatStore/mod.ts'
import type { ResumeState } from '#shared/models/Chat/document/resume.ts'
import { replyContextBlocks, restoredReplySource } from './responseSource.ts'

export interface InterruptedTurn {
  /** What the person had sent */
  message: string
  /** Notebook time it was sent, YYYY-MM-DD HH:MM; null when the turn was unstamped */
  when: string | null
}

/** Read the source before setting aside an unanswered question. They share the last model message. */
export function snapshotConversation(id: string, loaded: ResumeSession) {
  const replySource = restoredReplySource(loaded, id)
  const { state, interrupted } = interruptedOf(loaded.state)
  if (replySource && interrupted && !state.conversation.length && !state.pendingContext?.length) {
    // A long source may still have earlier blocks in history. Restore the whole source once for the retry.
    const history = state.modelMessages ?? []
    const partial = history.findIndex(
      (message) =>
        message?.role === 'user' &&
        typeof message.content === 'string' &&
        message.content.startsWith(replyBackgroundPrefix),
    )
    if (partial >= 0) state.modelMessages = history.slice(0, partial)
    state.pendingContext = replyContextBlocks(replySource)
  }
  return { state, interrupted, replySource }
}

/** The state to restore, and the message it was answering when it went down, if it was. */
export function interruptedOf(state: ResumeState): { state: ResumeState; interrupted: InterruptedTurn | null } {
  const last = state.conversation.at(-1)
  if (last?.role !== 'user') return { state, interrupted: null }
  return {
    state: {
      ...state,
      conversation: state.conversation.slice(0, -1),
      ...(state.modelMessages
        ? {
            modelMessages:
              state.modelMessages.at(-1)?.role === 'user' ? state.modelMessages.slice(0, -1) : state.modelMessages,
          }
        : {}),
    },
    interrupted: { message: last.content, when: last.when ?? null },
  }
}
