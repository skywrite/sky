import { useCallback, useEffect, useState } from 'react'
import type { ChatMetadataView } from '../../../service/handler/chat/enrichment.ts'

const ENRICH_POLL_MS = 1500

/**
 * Live chat metadata (tags, links, files, and background enrichment status).
 * Re-reads whenever `version` moves, polls quietly while background enrichment
 * is running, and saves user tag/link edits immediately to the live session.
 */
export function useChatMetadata(id: string, version: number, initial: ChatMetadataView | null = null) {
  const [metadata, setMetadata] = useState<ChatMetadataView | null>(initial)
  const [error, setError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    if (initial) setMetadata(initial)
  }, [initial])

  useEffect(() => {
    if (!id) return
    let alive = true
    const read = async () => {
      try {
        const response = await fetch(`/chat/${encodeURIComponent(id)}/metadata`)
        if (!alive || !response.ok) return
        setMetadata((await response.json()) as ChatMetadataView)
        setError(null)
      } catch {
        // Keep the last known metadata until the service answers again.
      }
    }
    void read()
    return () => {
      alive = false
    }
  }, [id, version])

  // While background progressive enrichment is running, poll quietly so new
  // links & tags land in the Details rail as soon as the model returns.
  const enriching = metadata?.enriching === true
  useEffect(() => {
    if (!id || !enriching) return
    let alive = true
    const timer = window.setInterval(async () => {
      try {
        const response = await fetch(`/chat/${encodeURIComponent(id)}/metadata`)
        if (!alive || !response.ok) return
        setMetadata((await response.json()) as ChatMetadataView)
      } catch {
        // Next tick retries.
      }
    }, ENRICH_POLL_MS)
    return () => {
      alive = false
      window.clearInterval(timer)
    }
  }, [id, enriching])

  const patch = useCallback(
    async (body: { tags?: string[]; rel?: string[] }) => {
      if (!id) return
      setSaving(true)
      setError(null)
      try {
        const response = await fetch(`/chat/${encodeURIComponent(id)}/metadata`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        })
        const data = (await response.json().catch(() => ({}))) as ChatMetadataView & { message?: string }
        if (!response.ok) throw new Error(data.message ?? 'Could not save your changes. Try again.')
        setMetadata(data)
      } catch (err) {
        const message = err instanceof Error ? err.message : 'Could not save your changes. Try again.'
        setError(message)
        throw err
      } finally {
        setSaving(false)
      }
    },
    [id],
  )

  const updateTags = useCallback((tags: string[]) => patch({ tags }), [patch])
  const updateRel = useCallback((rel: string[]) => patch({ rel }), [patch])

  return { metadata, error, saving, updateTags, updateRel }
}
