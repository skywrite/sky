import * as path from 'node:path'
import { splitChatFiles } from '#universal/ai/chatFiles.ts'
import { type MadeAttempts, madeAttempts } from './attempts.ts'
import { attemptOf, madeBy } from './makers.ts'
import type { MadeStore } from './store.ts'
import type { MadeRun } from './types.ts'

export interface MadeObserverOptions {
  store: MadeStore
  /** The notebook root; a day note is remembered by its path under it */
  notebookDir: string
  /** The notebook's date and time, `YYYY-MM-DD HH:MM` */
  now: () => Promise<string>
  /** Epoch milliseconds */
  clock: () => number
  attempts?: MadeAttempts
  warn?: (message: string) => void
}

/** A chat's turn, as far as making reads it. */
interface Turn {
  role: string
  content: string
}

/** Hears each tool run of a chat as it starts and ends. It never fails the chat: a record that cannot be kept is a warning. */
export type MadeObserver = (thread: string, run: MadeRun, turns: readonly Turn[]) => Promise<void>

const ASK_CHARS = 2000

/** The person's words the running turn answers, without the file references a message can carry. */
export function askOf(turns: readonly Turn[]): string | undefined {
  const last = turns.findLast((turn) => turn.role === 'user')
  if (!last) return undefined
  const text = splitChatFiles(last.content).text.trim()
  if (!text) return undefined
  return text.length > ASK_CHARS ? `${text.slice(0, ASK_CHARS - 1)}…` : text
}

/**
 * Keeps Sky Made's records from a chat's tool runs. A run that is still going shows as being made;
 * one that ends well leaves a record for each thing it made, with the chat and the words that asked
 * for it; one that fails stays listed as stopped.
 */
export function observeMade(options: MadeObserverOptions): MadeObserver {
  const attempts = options.attempts ?? madeAttempts
  return async (thread, run, turns) => {
    try {
      const ask = askOf(turns)
      if (run.status === null) {
        const attempt = run.callId ? attemptOf(run) : null
        if (attempt && run.callId) attempts.start({ id: run.callId, ...attempt, thread, ask, at: options.clock() })
        return
      }
      if (run.status !== 'success') {
        if (run.callId) attempts.stop(run.callId, run.error?.trim() || failureOf(run.output))
        return
      }
      const drafts = madeBy(run)
      if (run.callId) attempts.finish(run.callId)
      if (drafts.length === 0) return
      const created = await options.now()
      for (const draft of drafts) {
        const { note, ...made } = draft
        const inNotebook = note && !path.relative(options.notebookDir, note).startsWith('..')
        await options.store.add({
          ...made,
          ...(inNotebook ? { note: path.relative(options.notebookDir, note) } : {}),
          created,
          at: options.clock(),
          ...(ask ? { ask } : {}),
          thread,
          ...(run.callId ? { call: run.callId } : {}),
          tool: run.tool,
        })
      }
    } catch (error) {
      options.warn?.(`[made] could not keep a record of ${run.tool}: ${(error as Error).message}`)
    }
  }
}

/** Why a run that reported failure says it failed. */
function failureOf(output: unknown): string {
  const error = output !== null && typeof output === 'object' ? (output as { error?: unknown }).error : undefined
  return typeof error === 'string' && error.trim() ? error.trim() : 'The chat has the reason.'
}
