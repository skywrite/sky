import type { InlineMediaRef } from '#lib/views/schema.ts'
import { presentationSessionKey } from '../apps/routes.ts'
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
  kind?: 'app' | 'slides'
}): Promise<{ ok: boolean; browser?: string; stagePath?: string; reason?: string }> {
  try {
    const res = await fetch('/apps/_api/present/open-stage', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        slug: options.slug,
        ...(options.kind && { kind: options.kind }),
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

export interface PopOutDeckOptions {
  slug?: string
  ownerKey?: string
  kind?: 'app' | 'slides'
  ensureSaved?: () => Promise<{ slug: string; href: string; ownerKey?: string; kind?: 'app' | 'slides' }>
  state?: SyncedDeckState
}

export interface PopOutDeckResult {
  ok: boolean
  slug?: string
  href?: string
  stagePath?: string
  browser?: string
  error?: string
}

/**
 * Pop a slide deck out into a clean standalone chromeless stage window (or popup fallback),
 * syncing its current slide index, theme, and interactive controls before opening.
 */
export async function popOutDeck(options: PopOutDeckOptions): Promise<PopOutDeckResult> {
  let slug = options.slug
  let ownerKey = options.ownerKey
  let kind = options.kind
  let href: string | undefined

  if (!slug) {
    if (!options.ensureSaved) return { ok: false, error: 'Save this deck before popping it out.' }
    const saved = await options.ensureSaved()
    slug = saved.slug
    href = saved.href
    ownerKey = saved.ownerKey ?? ownerKey
    kind = saved.kind ?? kind
  }

  const sessionKey = presentationSessionKey(slug, ownerKey)
  if (options.state) {
    await fetch(`/apps/_api/present/${encodeURIComponent(sessionKey)}/sync`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ type: 'state', state: options.state }),
    }).catch(() => {})
  }

  const result = await openChromelessStage({ slug, ownerKey, kind })
  const stagePath =
    result.stagePath ??
    (ownerKey
      ? `/agents/${encodeURIComponent(ownerKey)}/apps/${encodeURIComponent(slug)}/stage`
      : kind === 'slides'
        ? `/slides/${encodeURIComponent(slug)}/stage`
        : `/apps/${encodeURIComponent(slug)}/stage`)
  if (result.ok) return { ok: true, slug, href, stagePath, browser: result.browser }

  const popup = window.open(stagePath, `sky-stage:${sessionKey}`, 'popup,width=1280,height=740')
  if (popup) return { ok: true, slug, href, stagePath }
  return {
    ok: false,
    slug,
    href,
    stagePath,
    error: 'Pop-up was blocked by the browser. Allow pop-ups for Sky or open the App directly.',
  }
}

export async function exportCompiledDeckPdf(options: {
  title: string
  code: string
  data?: string
  inlineMedia?: InlineMediaRef[]
  mediaSlug?: string
  theme?: DeckTheme
  sharedState?: Record<string, unknown>
  colorScheme?: 'light' | 'dark'
}): Promise<void> {
  const res = await fetch('/apps/_api/compile/pdf', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      title: options.title,
      code: options.code,
      ...(options.data !== undefined && { data: options.data }),
      ...(options.inlineMedia?.length && { inlineMedia: options.inlineMedia }),
      ...(options.mediaSlug && { mediaSlug: options.mediaSlug }),
      ...(options.theme && { theme: options.theme }),
      ...(options.sharedState && { sharedState: options.sharedState }),
      ...(options.colorScheme && { colorScheme: options.colorScheme }),
    }),
  })
  if (!res.ok) {
    const json = (await res.json().catch(() => null)) as { message?: string } | null
    throw new Error(json?.message || 'Could not export PDF.')
  }
  const slug = options.title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
  triggerBlobDownload(`${slug || 'slides'}.pdf`, await res.blob())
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
