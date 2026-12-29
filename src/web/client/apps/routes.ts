import type { SkyAppSummary } from '#lib/views/apps.ts'
import { epochMillisecondsNow, ZonedDateTime } from '#universal/dates/nbdt/mod.ts'
import { agentAppHref } from '../agents/routes.ts'

/**
 * URL routing for Apps and Slides:
 * - `/apps` — global shelf across Sky and running agents
 * - `/apps/<slug>` — detail view for a kept Sky App
 * - `/apps/<slug>/stage` — full-bleed audience presentation stage for a kept Sky App
 * - `/slides/<slug>` — standalone deck view opened from Sky Made or Chat
 * - `/slides/<slug>/stage` — full-bleed audience presentation stage for a Sky Slides deck
 */
export const APPS_HREF = '/apps'
export const SLIDES_HREF = '/slides'

export type AppRoute = { kind: 'shelf' } | { kind: 'kept'; slug: string } | { kind: 'kept-stage'; slug: string }
export type SlidesRoute = { kind: 'deck'; slug: string } | { kind: 'deck-stage'; slug: string }

function decode(segment: string | undefined): string | null {
  if (!segment) return null
  try {
    return decodeURIComponent(segment)
  } catch {
    return null
  }
}

export function appsRouteOf(pathname: string): AppRoute | null {
  if (pathname !== APPS_HREF && !pathname.startsWith(`${APPS_HREF}/`)) return null
  const rest = pathname.slice(APPS_HREF.length).replace(/^\/+|\/+$/g, '')
  if (!rest) return { kind: 'shelf' }
  const segments = rest.split('/')
  const first = decode(segments[0])
  if (!first || first === '_api') return null
  const second = decode(segments[1])
  if (second === 'stage') return { kind: 'kept-stage', slug: first }
  return { kind: 'kept', slug: first }
}

export function slidesRouteOf(pathname: string): SlidesRoute | null {
  if (!pathname.startsWith(`${SLIDES_HREF}/`)) return null
  const rest = pathname.slice(SLIDES_HREF.length).replace(/^\/+|\/+$/g, '')
  if (!rest) return null
  const segments = rest.split('/')
  const first = decode(segments[0])
  if (!first || first === '_api') return null
  const second = decode(segments[1])
  if (second === 'stage') return { kind: 'deck-stage', slug: first }
  return { kind: 'deck', slug: first }
}

export function appHref(slug?: string | null): string {
  return slug ? `${APPS_HREF}/${encodeURIComponent(slug)}` : APPS_HREF
}

export function appStageHref(slug: string): string {
  return `${APPS_HREF}/${encodeURIComponent(slug)}/stage`
}

export function slidesHref(slug: string): string {
  return `${SLIDES_HREF}/${encodeURIComponent(slug)}`
}

export function slidesStageHref(slug: string): string {
  return `${SLIDES_HREF}/${encodeURIComponent(slug)}/stage`
}

export function presentationSessionKey(slug: string, ownerKey?: string): string {
  return ownerKey ? `agent:${ownerKey}:${slug}` : `kept:${slug}`
}

export function appTargetHref(app: Pick<SkyAppSummary, 'slug' | 'ownerKey'>): string {
  return app.ownerKey ? agentAppHref(app.ownerKey, app.slug) : appHref(app.slug)
}

export function appStatus(app: SkyAppSummary) {
  if (app.server === 'starting') return 'Starting'
  if (app.server) return app.server === 'running' && !app.offline ? 'Live' : 'Offline'
  if (app.offline) return 'Saved copy'
  if (app.origin === 'agent' || app.source === 'agent') return 'Living App'
  return app.kind === 'slides' ? 'Sky Slides' : 'Kept from Chat'
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

function parseAppTimestamp(stamp: string): { epochMs: number; date: string } | null {
  const utc = stamp.match(/^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2})(?::\d{2}(?:\.\d+)?)?Z$/)
  if (utc) {
    const parsed = new ZonedDateTime(`${utc[1]} ${utc[2]}`, 'UTC')
    return { epochMs: parsed.epochMilliseconds, date: parsed.date }
  }
  const offset = stamp.match(/^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2})(?::\d{2}(?:\.\d+)?)?\s*([+-])(\d{2}):(\d{2})$/)
  if (offset) {
    const asUtc = new ZonedDateTime(`${offset[1]} ${offset[2]}`, 'UTC')
    const sign = offset[3] === '+' ? 1 : -1
    const offsetMs = sign * (Number(offset[4]) * 60 + Number(offset[5])) * 60_000
    return { epochMs: asUtc.epochMilliseconds - offsetMs, date: offset[1]! }
  }
  const zoned = stamp.match(/^(\d{4}-\d{2}-\d{2})\s+(\d{2}:\d{2})(?::\d{2})?\s+([A-Za-z0-9_/+.-]+)$/)
  if (zoned) {
    try {
      const parsed = new ZonedDateTime(`${zoned[1]} ${zoned[2]}`, zoned[3])
      return { epochMs: parsed.epochMilliseconds, date: parsed.date }
    } catch {
      return null
    }
  }
  try {
    const parsed = ZonedDateTime.fromString(stamp)
    return { epochMs: parsed.epochMilliseconds, date: parsed.date }
  } catch {
    return null
  }
}

export function formatAppUpdated(stamp: string): string {
  const parsed = parseAppTimestamp(stamp)
  if (!parsed) return 'Updated recently'
  const diffMs = Math.max(0, epochMillisecondsNow() - parsed.epochMs)
  const mins = Math.floor(diffMs / 60_000)
  if (mins < 1) return 'Updated just now'
  if (mins < 60) return `Updated ${mins}m ago`
  const hours = Math.floor(mins / 60)
  if (hours < 24) return `Updated ${hours}h ago`
  const days = Math.floor(hours / 24)
  if (days < 7) return `Updated ${days}d ago`
  const [, m, d] = parsed.date.split('-')
  const month = MONTHS[Number(m) - 1] ?? ''
  return `Updated ${month} ${Number(d)}`
}
