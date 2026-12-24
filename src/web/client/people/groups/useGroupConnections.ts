import { useEffect, useState } from 'react'
import { canvasIssue, type Connection } from '#shared/models/Canvas/mod.ts'
import { peopleApi } from '../peopleApi.ts'
import { membersOf, type Draft } from './draft.ts'

/** The preview and the settled recording share a single roster request.
 * Replacing a member or typing an explicit connection invalidates the result. */
export function useGroupConnections(draft: Draft, ownerId: string | undefined, enabled: boolean) {
  const [answer, setAnswer] = useState<{ key: string; links: Connection[] }>()
  const members = membersOf(draft)
    .filter((p) => !p.create)
    .map((p) => p.id)
    .sort()
  const eligible =
    enabled &&
    ownerId &&
    members.includes(ownerId) &&
    members.length >= 2 &&
    draft.connectionMode !== 'manual' &&
    (!draft.connections.length || draft.connectionMode === 'suggested')
  const key = eligible ? JSON.stringify({ group: draft.name, members }) : ''
  useEffect(() => {
    if (!key || answer?.key === key) return
    const request = new AbortController()
    const timer = window.setTimeout(async () => {
      try {
        const links = await peopleApi<Connection[]>(
          '/group/connections',
          JSON.parse(key),
          AbortSignal.any([request.signal, AbortSignal.timeout(6000)]),
        )
        if (!request.signal.aborted) setAnswer({ key, links })
      } catch {
        // Manual drawing and dictation stay available while the service is offline.
      }
    }, 300)
    return () => {
      window.clearTimeout(timer)
      request.abort()
    }
  }, [key, answer?.key])

  if (!key || answer?.key !== key) return
  const connections = answer.links
  if (JSON.stringify(draft.connections) === JSON.stringify(connections)) return
  if (connections.some((c) => !members.includes(c.from) || !members.includes(c.to))) return
  const next: Draft = { ...draft, connections, connectionMode: 'suggested' }
  if (!canvasIssue(next)) return next
}
