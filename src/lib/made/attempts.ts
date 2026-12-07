import type { MadeKind } from './types.ts'

/** A thing being made, or one whose making stopped before it was finished. */
export interface MadeAttempt {
  /** The tool call's id */
  id: string
  kind: MadeKind
  title: string
  thread: string
  ask?: string
  state: 'making' | 'stopped'
  /** Why it stopped, in the tool's own words */
  reason?: string
  /** Epoch milliseconds when it started */
  at: number
}

const KEPT_STOPPED = 20

/**
 * What is being made right now. It lives in the service's memory: a tool run ends with the service,
 * so there is nothing to carry across a restart.
 */
export class MadeAttempts {
  private readonly entries = new Map<string, MadeAttempt>()

  /** A run has started, or reports again from a later phase: the first report stands. */
  start(attempt: Omit<MadeAttempt, 'state'>): void {
    if (!this.entries.has(attempt.id)) this.entries.set(attempt.id, { ...attempt, state: 'making' })
  }

  /**
   * The thing was made. A stopped try at the same kind of thing in the same chat has been answered
   * by it: a chat that failed once and then got there needs nothing more from the person.
   */
  finish(id: string): void {
    const done = this.entries.get(id)
    this.entries.delete(id)
    if (!done) return
    for (const [key, entry] of this.entries) {
      if (entry.state === 'stopped' && entry.thread === done.thread && entry.kind === done.kind)
        this.entries.delete(key)
    }
  }

  /** The run ended without making the thing; it stays listed until dismissed. */
  stop(id: string, reason: string): void {
    const entry = this.entries.get(id)
    if (!entry) return
    this.entries.set(id, { ...entry, state: 'stopped', reason })
    const stopped = [...this.entries.values()].filter((each) => each.state === 'stopped')
    for (const old of stopped.slice(0, Math.max(0, stopped.length - KEPT_STOPPED))) this.entries.delete(old.id)
  }

  dismiss(id: string): boolean {
    return this.entries.get(id)?.state === 'stopped' && this.entries.delete(id)
  }

  list(state: MadeAttempt['state']): MadeAttempt[] {
    return [...this.entries.values()].filter((entry) => entry.state === state).sort((a, b) => b.at - a.at)
  }
}

/** The service's one list of what is being made: the chat reports into it, the page reads it. */
export const madeAttempts = new MadeAttempts()
