/**
 * Custom Slack workspace emoji catalog and local image cache.
 *
 * Slack's `emoji.list` returns custom workspace emojis (animated GIFs, PNGs,
 * WebP/JPEG images) plus `alias:<target>` pointers (which may target another
 * custom emoji or a standard Unicode shortcode). The catalog is cached under
 * Sky's state directory (`state/slack/emojis.json`), never inside the notebook.
 * Individual emoji images are downloaded lazily on first render, validated as
 * raster images from Slack's CDN, and served locally so messages and markdown
 * documents never load arbitrary remote images in the browser.
 */

import { createHash } from 'node:crypto'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import * as path from 'node:path'
import { calendarInstant, instantNow } from '#universal/dates/nbdt/mod.ts'
import { resolveStandardEmoji } from './standard.ts'

export const VALID_EMOJI_NAME = /^[a-z0-9_+-]{1,100}$/
export const DEFAULT_EMOJI_ROUTE_PREFIX = '/explorer/_api/emoji/slack'

const CATALOG_FILE = 'emojis.json'
const IMAGE_CACHE_DIR = 'emoji-cache'
const ALIAS_PREFIX = 'alias:'
const MAX_ALIAS_DEPTH = 8
const MAX_IMAGE_BYTES = 5 * 1024 * 1024
const MAX_REDIRECTS = 3
const INITIAL_FETCH_WAIT_MS = 5_000
const DEFAULT_TTL_MS = 24 * 60 * 60 * 1000
const DEFAULT_RETRY_COOLDOWN_MS = 5 * 60 * 1000
const DEFAULT_MISS_REFRESH_COOLDOWN_MS = 15 * 60 * 1000

const ALLOWED_IMAGE_TYPES: Record<string, string> = {
  'image/png': '.png',
  'image/gif': '.gif',
  'image/webp': '.webp',
  'image/jpeg': '.jpg',
  'image/apng': '.apng',
}

const EXT_TO_CONTENT_TYPE: Record<string, string> = {
  '.png': 'image/png',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.apng': 'image/apng',
}

const CACHE_EXTENSIONS = ['.png', '.gif', '.webp', '.jpg', '.apng'] as const

export type ResolvedSlackEmoji =
  | { kind: 'unicode'; name: string; unicode: string; usedSkinTones: 0 | 1 | 2 }
  | { kind: 'image'; name: string; src: string; sourceUrl: string; version: string; usedSkinTones: 0 }

export interface EmojiResolver {
  resolve(name: string, skinTones?: readonly string[]): ResolvedSlackEmoji | null
  /** Notified when prose contains a well-formed shortcode that did not resolve. */
  onUnknown?: (name: string) => void
}

export interface SlackEmojiCatalogPayload {
  workspace?: string
  emoji: Record<string, string>
}

export interface SlackEmojiStoreOptions {
  /** Directory under Sky's state root (e.g. `<userDataDir>/state/slack`). */
  stateDir: string
  /** Public route prefix where custom emoji images are served (default `/explorer/_api/emoji/slack`). */
  routePrefix?: string
  /** Fetch the workspace's `emoji.list` map; omitted when Slack is offline or mocked with `initialCatalog`. */
  fetchCatalog?: () => Promise<SlackEmojiCatalogPayload | null>
  /** Test seam for image downloads; defaults to a Slack-CDN-restricted `fetch`. */
  fetchImage?: (url: string, signal?: AbortSignal) => Promise<Response>
  /** Test seam for epoch ms; defaults to `calendarInstant(instantNow())`. */
  now?: () => number
  /** How long a cached catalog stays fresh before background refresh (default 24h). */
  ttlMs?: number
  /** Minimum wait after a failed catalog fetch before trying again (default 5m). */
  retryCooldownMs?: number
  /** Minimum age of a cached catalog before an unknown shortcode triggers a background refresh (default 15m). */
  missRefreshCooldownMs?: number
  /** Pre-populated custom emoji map (useful in tests and fixtures). */
  initialCatalog?: Record<string, string>
}

interface PersistedCatalog {
  fetchedAtMs: number
  workspace?: string
  emoji: Record<string, string>
}

export interface CachedEmojiImage {
  filePath: string
  bytes: Uint8Array
  contentType: string
  version: string
}

/** Only HTTPS URLs on Slack's emoji CDN (`*.slack-edge.com`) may be fetched or cached. */
export function isAllowedSlackEmojiUrl(raw: string): boolean {
  try {
    const url = new URL(raw)
    if (url.protocol !== 'https:') return false
    if (url.username || url.password || url.port) return false
    return /^(?:[a-z0-9-]+\.)?slack-edge\.com$/i.test(url.hostname)
  } catch {
    return false
  }
}

export function emojiVersionOf(sourceUrl: string): string {
  return createHash('sha256').update(sourceUrl).digest('hex').slice(0, 12)
}

export function emojiRouteHref(name: string, sourceUrl: string, routePrefix = DEFAULT_EMOJI_ROUTE_PREFIX): string {
  return `${routePrefix}/${encodeURIComponent(name)}?v=${emojiVersionOf(sourceUrl)}`
}

function normalizeCatalogMap(raw: Record<string, string>): Record<string, string> {
  const clean: Record<string, string> = {}
  for (const [key, value] of Object.entries(raw)) {
    const name = key.trim().toLowerCase()
    if (!VALID_EMOJI_NAME.test(name) || typeof value !== 'string') continue
    const trimmed = value.trim()
    if (trimmed.startsWith(ALIAS_PREFIX)) {
      const target = trimmed.slice(ALIAS_PREFIX.length).trim().toLowerCase()
      if (VALID_EMOJI_NAME.test(target)) clean[name] = `${ALIAS_PREFIX}${target}`
    } else if (isAllowedSlackEmojiUrl(trimmed)) {
      clean[name] = trimmed
    }
  }
  return clean
}

async function fetchSlackCdnImage(url: string, signal?: AbortSignal): Promise<Response> {
  let current = url
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    if (!isAllowedSlackEmojiUrl(current)) {
      throw new Error('Blocked non-Slack emoji image URL.')
    }
    const timeout = AbortSignal.timeout(10_000)
    const response = await fetch(current, {
      redirect: 'manual',
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    })
    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get('location')
      if (!location) return response
      current = new URL(location, current).href
      continue
    }
    return response
  }
  throw new Error('Too many redirects while fetching Slack emoji image.')
}

async function writeFileAtomic(target: string, bytes: Uint8Array | string): Promise<void> {
  await mkdir(path.dirname(target), { recursive: true })
  const partial = `${target}.${process.pid}.${Math.random().toString(36).slice(2, 8)}.partial`
  try {
    await writeFile(partial, bytes)
    await rename(partial, target)
  } finally {
    await rm(partial, { force: true }).catch(() => {})
  }
}

function urlExtensionHint(url: string): string | null {
  try {
    const ext = path.posix.extname(new URL(url).pathname).toLowerCase()
    if (ext === '.jpeg') return '.jpg'
    return ext in EXT_TO_CONTENT_TYPE ? ext : null
  } catch {
    return null
  }
}

export class SlackEmojiStore {
  private readonly stateDir: string
  private readonly catalogPath: string
  private readonly cacheDir: string
  private readonly routePrefix: string
  private readonly fetchCatalog?: () => Promise<SlackEmojiCatalogPayload | null>
  private readonly fetchImage: (url: string, signal?: AbortSignal) => Promise<Response>
  private readonly now: () => number
  private readonly ttlMs: number
  private readonly retryCooldownMs: number
  private readonly missRefreshCooldownMs: number

  private loadedFromDisk = false
  private catalog: Record<string, string> = {}
  private fetchedAtMs: number | null = null
  private lastAttemptMs: number | null = null
  private refreshing: Promise<void> | null = null
  private downloading = new Map<string, Promise<CachedEmojiImage | null>>()

  constructor(options: SlackEmojiStoreOptions) {
    this.stateDir = options.stateDir
    this.catalogPath = path.join(this.stateDir, CATALOG_FILE)
    this.cacheDir = path.join(this.stateDir, IMAGE_CACHE_DIR)
    this.routePrefix = options.routePrefix ?? DEFAULT_EMOJI_ROUTE_PREFIX
    this.fetchCatalog = options.fetchCatalog
    this.fetchImage = options.fetchImage ?? fetchSlackCdnImage
    this.now = options.now ?? (() => calendarInstant(instantNow()))
    this.ttlMs = options.ttlMs ?? DEFAULT_TTL_MS
    this.retryCooldownMs = options.retryCooldownMs ?? DEFAULT_RETRY_COOLDOWN_MS
    this.missRefreshCooldownMs = options.missRefreshCooldownMs ?? DEFAULT_MISS_REFRESH_COOLDOWN_MS
    if (options.initialCatalog) {
      this.catalog = normalizeCatalogMap(options.initialCatalog)
      this.fetchedAtMs = this.now()
      this.loadedFromDisk = true
    }
  }

  private async loadDiskCatalog(): Promise<void> {
    if (this.loadedFromDisk) return
    this.loadedFromDisk = true
    try {
      const text = await readFile(this.catalogPath, 'utf8')
      const parsed = JSON.parse(text) as Partial<PersistedCatalog>
      if (parsed && typeof parsed.emoji === 'object' && parsed.emoji !== null) {
        this.catalog = normalizeCatalogMap(parsed.emoji)
        this.fetchedAtMs =
          typeof parsed.fetchedAtMs === 'number' && Number.isFinite(parsed.fetchedAtMs) ? parsed.fetchedAtMs : 0
      }
    } catch {
      // Missing or unreadable cache is treated as cold start.
    }
  }

  private canAttemptFetch(): boolean {
    if (!this.fetchCatalog) return false
    if (this.lastAttemptMs !== null && this.now() - this.lastAttemptMs < this.retryCooldownMs) return false
    return true
  }

  /** Refresh the Slack workspace catalog, deduplicating concurrent requests. */
  refresh(): Promise<void> {
    if (this.refreshing) return this.refreshing
    if (!this.canAttemptFetch()) return Promise.resolve()
    this.lastAttemptMs = this.now()
    const run = (async () => {
      try {
        const result = await this.fetchCatalog!()
        if (!result) return
        const emoji = normalizeCatalogMap(result.emoji)
        const fetchedAtMs = this.now()
        this.catalog = emoji
        this.fetchedAtMs = fetchedAtMs
        const payload: PersistedCatalog = {
          fetchedAtMs,
          ...(result.workspace ? { workspace: result.workspace } : {}),
          emoji,
        }
        await writeFileAtomic(this.catalogPath, JSON.stringify(payload))
      } catch {
        // Slack unavailable or offline — keep whatever catalog is already cached.
      }
    })().finally(() => {
      this.refreshing = null
    })
    this.refreshing = run
    return run
  }

  /**
   * Prepare an `EmojiResolver` for rendering a page or document.
   * On a cold cache, waits briefly for the initial `emoji.list` fetch so the first
   * load renders custom emojis right away. Once cached, returns immediately and
   * refreshes stale catalogs in the background.
   */
  async prepare(options: { awaitInitial?: boolean } = {}): Promise<EmojiResolver> {
    await this.loadDiskCatalog()
    const age = this.fetchedAtMs === null ? Number.POSITIVE_INFINITY : this.now() - this.fetchedAtMs
    if (this.fetchedAtMs === null && this.canAttemptFetch()) {
      const work = this.refresh()
      if (options.awaitInitial !== false) {
        await Promise.race([work, new Promise<void>((resolve) => setTimeout(resolve, INITIAL_FETCH_WAIT_MS).unref())])
      }
    } else if (age >= this.ttlMs && this.canAttemptFetch()) {
      void this.refresh()
    }

    const snapshot = this.catalog
    return {
      resolve: (name, skinTones) => this.resolveFrom(snapshot, name, skinTones),
      onUnknown: () => {
        if (!this.canAttemptFetch()) return
        const since = this.fetchedAtMs === null ? Number.POSITIVE_INFINITY : this.now() - this.fetchedAtMs
        if (since >= this.missRefreshCooldownMs) void this.refresh()
      },
    }
  }

  /** Resolve a shortcode synchronously against the currently loaded catalog plus standard Unicode emojis. */
  resolve(name: string, skinTones?: readonly string[]): ResolvedSlackEmoji | null {
    return this.resolveFrom(this.catalog, name, skinTones)
  }

  private resolveFrom(
    catalog: Record<string, string>,
    rawName: string,
    skinTones?: readonly string[],
  ): ResolvedSlackEmoji | null {
    const name = rawName.toLowerCase()
    if (!VALID_EMOJI_NAME.test(name)) return null

    if (Object.hasOwn(catalog, name)) {
      let current = name
      const visited = new Set<string>([current])
      for (let depth = 0; depth < MAX_ALIAS_DEPTH; depth++) {
        const value = catalog[current]
        if (!value) break
        if (value.startsWith(ALIAS_PREFIX)) {
          const next = value.slice(ALIAS_PREFIX.length)
          if (visited.has(next)) return null
          visited.add(next)
          if (Object.hasOwn(catalog, next)) {
            current = next
            continue
          }
          const standard = resolveStandardEmoji(next, skinTones)
          return standard
            ? { kind: 'unicode', name, unicode: standard.unicode, usedSkinTones: standard.usedSkinTones }
            : null
        }
        if (isAllowedSlackEmojiUrl(value)) {
          return {
            kind: 'image',
            name,
            src: emojiRouteHref(name, value, this.routePrefix),
            sourceUrl: value,
            version: emojiVersionOf(value),
            usedSkinTones: 0,
          }
        }
        return null
      }
      return null
    }

    const standard = resolveStandardEmoji(name, skinTones)
    return standard ? { kind: 'unicode', name, unicode: standard.unicode, usedSkinTones: standard.usedSkinTones } : null
  }

  private async readCachedImage(sourceUrl: string): Promise<CachedEmojiImage | null> {
    const hash = createHash('sha256').update(sourceUrl).digest('hex')
    const version = hash.slice(0, 12)
    const hint = urlExtensionHint(sourceUrl)
    const candidates = hint ? [hint, ...CACHE_EXTENSIONS.filter((ext) => ext !== hint)] : [...CACHE_EXTENSIONS]
    for (const ext of candidates) {
      const filePath = path.join(this.cacheDir, `${hash}${ext}`)
      try {
        const bytes = await readFile(filePath)
        if (bytes.byteLength > 0) {
          return { filePath, bytes, contentType: EXT_TO_CONTENT_TYPE[ext]!, version }
        }
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') continue
        throw error
      }
    }
    return null
  }

  /** Fetch (if not cached) and return the local bytes, MIME type, and version hash for a custom Slack emoji. */
  async serveImage(rawName: string): Promise<CachedEmojiImage | null> {
    const name = rawName.toLowerCase()
    if (!VALID_EMOJI_NAME.test(name)) return null
    await this.prepare()
    const resolved = this.resolve(name)
    if (!resolved || resolved.kind !== 'image') return null

    const cached = await this.readCachedImage(resolved.sourceUrl)
    if (cached) return cached

    const inFlight = this.downloading.get(resolved.sourceUrl)
    if (inFlight) return inFlight

    const work = this.downloadAndCache(resolved.sourceUrl, resolved.version).finally(() => {
      this.downloading.delete(resolved.sourceUrl)
    })
    this.downloading.set(resolved.sourceUrl, work)
    return work
  }

  private async downloadAndCache(sourceUrl: string, version: string): Promise<CachedEmojiImage | null> {
    try {
      const response = await this.fetchImage(sourceUrl)
      if (!response.ok) return null
      const rawType = (response.headers.get('content-type') ?? '').split(';')[0]!.trim().toLowerCase()
      const ext = ALLOWED_IMAGE_TYPES[rawType]
      if (!ext) return null
      const lengthHeader = Number(response.headers.get('content-length') ?? '0')
      if (Number.isFinite(lengthHeader) && lengthHeader > MAX_IMAGE_BYTES) return null
      const bytes = new Uint8Array(await response.arrayBuffer())
      if (bytes.byteLength === 0 || bytes.byteLength > MAX_IMAGE_BYTES) return null
      const hash = createHash('sha256').update(sourceUrl).digest('hex')
      const filePath = path.join(this.cacheDir, `${hash}${ext}`)
      await writeFileAtomic(filePath, bytes)
      return { filePath, bytes, contentType: rawType, version }
    } catch {
      return null
    }
  }

  /** Ensure a custom emoji image is cached on disk and return its local path (for PDF export). */
  async localImageFile(name: string): Promise<string | null> {
    const cached = await this.serveImage(name)
    return cached?.filePath ?? null
  }
}

export function createSlackEmojiStore(options: SlackEmojiStoreOptions): SlackEmojiStore {
  return new SlackEmojiStore(options)
}
