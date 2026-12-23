import { useRef } from 'react'
import type { Say } from '../useNotice.ts'
import { referenceApi } from './api.ts'
import { addedLine, type ReferenceItem, removedLine } from './items.ts'
import { readReferences } from './list.ts'

type Named = { title: string }

/** Past this, adding a large file says that it is still going. */
const SLOW_MS = 400

/** What a person can do with the reference files. Each says what it did, and holds the way back. */
export function useReferenceChanges(say: Say, clear: () => void) {
  const removing = useRef(new Set<string>()).current
  const failed = (problem: unknown) => say((problem as Error).message, { tone: 'failed' })

  const undo = (token: string) => async () => {
    try {
      const { restored } = await referenceApi<{ restored: 'all' | 'some' }>(`/undo/${encodeURIComponent(token)}`, {})
      if (restored === 'all') clear()
      else say('Put back what could be. The rest is still in the Trash.', { tone: 'failed' })
    } catch (problem) {
      failed(problem)
    }
    await readReferences()
  }
  const back = (token: string | null) => (token ? { undo: () => void undo(token)() } : {})

  return {
    /** Keep a thing from Sky Made, where it is */
    keep: async (made: string) => {
      try {
        const answer = await referenceApi<{ undo: string | null }>('/keep', { made })
        await readReferences()
        say('Kept in Reference Files', { tone: 'kept', ...back(answer.undo) })
      } catch (problem) {
        failed(problem)
      }
    },

    /** Copy files from this computer and keep them */
    add: async (files: File[]) => {
      if (files.length === 0) return
      const words = files.length === 1 ? `Adding “${files[0]!.name}”…` : `Adding ${files.length} files…`
      const slow = setTimeout(() => say(words, { tone: 'busy' }), SLOW_MS)
      try {
        const body = new FormData()
        for (const file of files) body.append('files', file)
        const answer = await referenceApi<{ added: Named[]; already: Named[]; undo: string | null }>('/files', body)
        clearTimeout(slow)
        await readReferences()
        say(addedLine(answer.added, answer.already), { tone: 'kept', ...back(answer.undo) })
      } catch (problem) {
        failed(problem)
      } finally {
        clearTimeout(slow)
      }
    },

    /** Put one under another subject, or under none */
    move: async (item: ReferenceItem, subject: string) => {
      try {
        await referenceApi(`/subject/${encodeURIComponent(item.id)}`, { subject })
      } catch (problem) {
        failed(problem)
      }
      await readReferences()
    },

    /** Take one off the page. Its copy goes to the Trash; what was never copied stays where it is. */
    remove: async (item: ReferenceItem) => {
      // Pressed again before the page caught up: it is on its way out already.
      if (removing.has(item.id)) return
      removing.add(item.id)
      try {
        const answer = await referenceApi<{ undo: string; trashed: number }>(
          `/remove/${encodeURIComponent(item.id)}`,
          {},
        )
        say(removedLine(item, answer.trashed), { tone: 'removed', ...back(answer.undo) })
      } catch (problem) {
        failed(problem)
      }
      await readReferences()
      removing.delete(item.id)
    },
  }
}
