import { existsSync } from 'node:fs'
import { z } from 'zod'
import { ThemeSlug } from './themes.ts'

export const PresentationSessionKey = z
  .string()
  .regex(
    /^(?:kept:[a-z0-9][a-z0-9-]{0,63}|agent:[a-z0-9]+(?:-[a-z0-9]+)*:[a-z0-9][a-z0-9-]{0,63})$/,
    'Invalid presentation session key.',
  )

export const DeckThemeSchema = ThemeSlug

export const PresentationStateSchema = z.strictObject({
  index: z.number().int().min(0).max(200).optional(),
  theme: DeckThemeSchema.optional(),
  sharedState: z.record(z.string().max(64), z.unknown()).optional(),
})
export type PresentationState = z.infer<typeof PresentationStateSchema>

export const PresentationSyncEventSchema = z.strictObject({
  type: z.enum(['state', 'hello', 'closed', 'close-stage']),
  state: PresentationStateSchema.optional(),
  senderId: z.string().max(80).optional(),
  _seq: z.string().max(120).optional(),
})
export type PresentationSyncEvent = z.infer<typeof PresentationSyncEventSchema>

const MAX_SESSIONS = 32
const encoder = new TextEncoder()

interface SessionBucket {
  state: PresentationState
  clients: Set<ReadableStreamDefaultController<Uint8Array>>
  updatedAt: number
}

/**
 * In-memory local presentation sync hub (SSE + POST companion to BroadcastChannel).
 * Keeps a chromeless Chromium `--app=` audience stage window synchronized with Sky's Presenter Console.
 */
export function createPresentationHub() {
  const sessions = new Map<string, SessionBucket>()

  function ensureBucket(key: string): SessionBucket {
    let bucket = sessions.get(key)
    if (!bucket) {
      if (sessions.size >= MAX_SESSIONS) {
        let oldestKey: string | null = null
        let oldestTime = Infinity
        for (const [candidateKey, candidate] of sessions) {
          if (candidate.clients.size === 0 && candidate.updatedAt < oldestTime) {
            oldestTime = candidate.updatedAt
            oldestKey = candidateKey
          }
        }
        if (oldestKey) sessions.delete(oldestKey)
      }
      bucket = { state: {}, clients: new Set(), updatedAt: performance.now() }
      sessions.set(key, bucket)
    }
    bucket.updatedAt = performance.now()
    return bucket
  }

  function getState(key: string): PresentationState | null {
    const bucket = sessions.get(key)
    if (!bucket) return null
    if (bucket.state.index === undefined && bucket.state.theme === undefined && !bucket.state.sharedState) return null
    return bucket.state
  }

  function publish(key: string, event: PresentationSyncEvent) {
    const bucket = ensureBucket(key)
    if (event.type === 'state' && event.state) {
      bucket.state = {
        ...(event.state.index !== undefined
          ? { index: event.state.index }
          : bucket.state.index !== undefined
            ? { index: bucket.state.index }
            : {}),
        ...(event.state.theme !== undefined
          ? { theme: event.state.theme }
          : bucket.state.theme !== undefined
            ? { theme: bucket.state.theme }
            : {}),
        ...(event.state.sharedState || bucket.state.sharedState
          ? { sharedState: { ...bucket.state.sharedState, ...event.state.sharedState } }
          : {}),
      }
    }
    const chunk = encoder.encode(`data: ${JSON.stringify(event)}\n\n`)
    for (const controller of bucket.clients) {
      try {
        controller.enqueue(chunk)
      } catch {
        bucket.clients.delete(controller)
      }
    }
  }

  function subscribe(key: string, controller: ReadableStreamDefaultController<Uint8Array>): () => void {
    const bucket = ensureBucket(key)
    bucket.clients.add(controller)
    return () => {
      bucket.clients.delete(controller)
    }
  }

  return { getState, publish, subscribe }
}

interface ChromiumApp {
  name: string
  bin: string
  matchUa: RegExp
}

const CHROMIUM_APPS: readonly ChromiumApp[] = [
  {
    name: 'Brave',
    bin: '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser',
    matchUa: /Brave/i,
  },
  {
    name: 'Chrome',
    bin: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    matchUa: /Chrome/i,
  },
  {
    name: 'Edge',
    bin: '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
    matchUa: /Edg/i,
  },
  {
    name: 'Chromium',
    bin: '/Applications/Chromium.app/Contents/MacOS/Chromium',
    matchUa: /Chromium/i,
  },
]

const VALID_STAGE_PATH =
  /^\/(?:(?:apps|slides)\/[a-z0-9][a-z0-9-]{0,63}|agents\/[a-z0-9]+(?:-[a-z0-9]+)*\/apps\/[a-z0-9][a-z0-9-]{0,63})\/stage$/

export function isValidLocalStageUrl(stageUrl: string): boolean {
  try {
    const parsed = new URL(stageUrl)
    if (parsed.protocol !== 'http:') return false
    if (parsed.hostname !== '127.0.0.1' && parsed.hostname !== 'localhost') return false
    return VALID_STAGE_PATH.test(parsed.pathname)
  } catch {
    return false
  }
}

export function openChromelessStageWindow(
  stageUrl: string,
  uaHint: string,
): { ok: true; browser: string } | { ok: false; reason: string } {
  if (!isValidLocalStageUrl(stageUrl)) {
    return { ok: false, reason: 'Invalid local stage URL.' }
  }
  const installed = CHROMIUM_APPS.filter((app) => existsSync(app.bin))
  const chosen = installed.find((app) => app.matchUa.test(uaHint)) ?? installed[0]
  if (!chosen) {
    return { ok: false, reason: 'No Chromium browser found in /Applications.' }
  }
  try {
    const proc = Bun.spawn([chosen.bin, `--app=${stageUrl}`, '--window-size=1280,760'], {
      stdout: 'ignore',
      stderr: 'ignore',
    })
    proc.unref()
    return { ok: true, browser: chosen.name }
  } catch (error) {
    return { ok: false, reason: error instanceof Error ? error.message : 'Failed to launch stage window.' }
  }
}
