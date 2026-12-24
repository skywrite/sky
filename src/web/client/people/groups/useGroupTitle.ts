import { useEffect, useState } from 'react'
import { peopleApi } from '../peopleApi.ts'
import { membersOf, type Draft } from './draft.ts'

/** A suggestion belongs to one roster. Never put it into undo history or
 * promote it to a chosen name just because another card was edited. */
export function useGroupTitle(draft: Draft) {
  const [result, setResult] = useState<{ key: string; name: string | null }>()
  const members = membersOf(draft)
  const key =
    !draft.name && members.length >= 2
      ? JSON.stringify(members.map((p) => (p.create ? { name: p.name } : { id: p.id })))
      : ''
  const ready = result?.key === key
  useEffect(() => {
    if (!key || ready) return
    const request = new AbortController()
    const timer = window.setTimeout(async () => {
      try {
        const { name } = await peopleApi<{ name: string | null }>(
          '/group/title',
          { members: JSON.parse(key) },
          AbortSignal.any([request.signal, AbortSignal.timeout(7500)]),
        )
        if (!request.signal.aborted) setResult({ key, name })
      } catch {
        // The owner can still name and save this group without a model.
      }
    }, 450)
    return () => {
      window.clearTimeout(timer)
      request.abort()
    }
  }, [key, ready])
  return ready ? (result.name ?? undefined) : undefined
}
