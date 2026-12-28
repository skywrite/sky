import type { DeckTheme } from './kit/context.ts'

export interface SyncedDeckState {
  index?: number
  theme?: DeckTheme
  sharedState?: Record<string, unknown>
}

export type DeckSyncEvent =
  | { type: 'state'; state: SyncedDeckState; senderId?: string }
  | { type: 'hello'; senderId?: string }
  | { type: 'closed'; senderId?: string }
  | { type: 'close-stage'; senderId?: string }

export async function fetchServerDeckState(sessionKey: string): Promise<SyncedDeckState | null> {
  try {
    const res = await fetch(`/apps/_api/present/${encodeURIComponent(sessionKey)}/state`, { cache: 'no-store' })
    if (!res.ok) return null
    const json = (await res.json()) as { state?: SyncedDeckState | null }
    return json.state ?? null
  } catch {
    return null
  }
}

export async function openChromelessStage(options: {
  slug: string
  ownerKey?: string
}): Promise<{ ok: boolean; browser?: string; stagePath?: string; reason?: string }> {
  try {
    const res = await fetch('/apps/_api/present/open-stage', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        slug: options.slug,
        ...(options.ownerKey && { ownerKey: options.ownerKey }),
      }),
    })
    const json = (await res.json().catch(() => null)) as {
      ok?: boolean
      browser?: string
      stagePath?: string
      reason?: string
      message?: string
    } | null
    if (!res.ok) return { ok: false, reason: json?.message || `HTTP ${res.status}` }
    return {
      ok: Boolean(json?.ok),
      browser: json?.browser,
      stagePath: json?.stagePath,
      reason: json?.reason,
    }
  } catch {
    return { ok: false, reason: 'Could not reach Sky local server.' }
  }
}

/**
 * Dual-transport bidirectional deck sync:
 * - BroadcastChannel for instant same-browser updates
 * - Local SSE + POST (`/apps/_api/present/:session/*`) so a chromeless Chromium `--app=` window stays synced too.
 */
export function createDeckChannel(sessionKey: string, onEvent: (event: DeckSyncEvent) => void) {
  const senderId = `${crypto.randomUUID().slice(0, 12)}`
  const encoded = encodeURIComponent(sessionKey)
  let lastSeq = ''
  let seq = 0

  const deliver = (raw: unknown) => {
    if (!raw || typeof raw !== 'object') return
    const msg = raw as DeckSyncEvent & { _seq?: string }
    if (msg.senderId === senderId) return
    if (msg._seq && msg._seq === lastSeq) return
    if (msg._seq) lastSeq = msg._seq
    onEvent(msg)
  }

  let bc: BroadcastChannel | null = null
  if (typeof BroadcastChannel !== 'undefined') {
    bc = new BroadcastChannel(`sky-slides:${sessionKey}`)
    bc.onmessage = (ev) => deliver(ev.data)
  }

  let es: EventSource | null = null
  if (typeof EventSource !== 'undefined') {
    es = new EventSource(`/apps/_api/present/${encoded}/stream`)
    es.onmessage = (ev) => {
      try {
        deliver(JSON.parse(ev.data))
      } catch {
        // ignore malformed stream message
      }
    }
  }

  const post = (event: DeckSyncEvent, options?: { useBeacon?: boolean }) => {
    const envelope = { ...event, senderId, _seq: `${senderId}:${++seq}` }
    try {
      bc?.postMessage(envelope)
    } catch {
      // ignore closed channel
    }
    const body = JSON.stringify(envelope)
    const url = `/apps/_api/present/${encoded}/sync`
    if (options?.useBeacon && typeof navigator !== 'undefined' && typeof navigator.sendBeacon === 'function') {
      navigator.sendBeacon(url, new Blob([body], { type: 'application/json' }))
    } else {
      void fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body,
        keepalive: Boolean(options?.useBeacon),
      }).catch(() => {})
    }
  }

  const close = () => {
    try {
      bc?.close()
    } catch {
      // ignore
    }
    try {
      es?.close()
    } catch {
      // ignore
    }
  }

  return { post, close }
}

export function triggerBlobDownload(filename: string, blob: Blob) {
  const safeName = filename.replace(/[^a-zA-Z0-9._-]+/g, '-').slice(0, 100) || 'download'
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = safeName
  document.body.appendChild(link)
  link.click()
  link.remove()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}
