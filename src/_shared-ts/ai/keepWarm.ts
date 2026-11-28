import { AsyncLocalStorage } from 'node:async_hooks'
import { currentUsageSource, logAIUsage } from '#shared/ai/usageLog.ts'
import type { TokenUsage } from '#universal/ai/tokenUsage.ts'
import { ZonedDateTime } from '#universal/dates/nbdt/mod.ts'

/**
 * A provider keeps a chat's prompt cached only for a while after the last request that read it.
 * A person who answers after that pays for the whole conversation again. While a chat is open, its
 * last request is sent again shortly before the cache would lapse, asking for no reply, so only a
 * cache read is billed. Each provider's wrapper below says how often and for how long.
 *
 * - Claude keeps a cache for five minutes from the start of the request that last read it. A refresh
 *   goes out every 4½ minutes with `max_tokens: 0`, for 30 minutes after the chat's last request of
 *   its own. See Anthropic's
 *   [pre-warming](https://platform.claude.com/docs/en/build-with-claude/prompt-caching#pre-warming-the-cache).
 * - Gemini 4 has only Google's automatic cache, kept for an unstated few minutes and sometimes less
 *   than one. A refresh goes out every minute with the request's own settings and one output token,
 *   for 15 minutes; a refresh with other settings misses the cache. Small chats are left alone: the
 *   last 2,050 tokens of every refresh are billed at the full price.
 *
 * Refreshing stops when its time is up, when a refresh fails, when two refreshes in a row miss the
 * cache, when the chat sends a request of its own (which then becomes the one kept), and when the chat
 * ends. One miss does not stop it: the refresh that missed has written the cache again, and Gemini's
 * automatic cache sometimes drops a chat within a minute.
 */

const chats = new AsyncLocalStorage<string | undefined>()

/** Mark a chat's own model call, so its cache is kept warm while the chat waits for the person. */
export function withWarmCache<T>(key: string | undefined, run: () => T): T {
  return key ? chats.run(key, run) : run()
}

interface Warm {
  url: string
  headers: Headers
  body: string
  model: string
  source: string
  /** When the chat's last request of its own started */
  since: number
  /** Whether the last refresh missed the cache */
  missed?: boolean
  cancel?: () => void
}

const warm = new Map<string, Warm>()

/** Stop keeping a chat's cache: the chat has ended. */
export function forgetWarmCache(key: string | undefined): void {
  if (!key) return
  warm.get(key)?.cancel?.()
  warm.delete(key)
}

export interface KeepWarmOptions {
  refreshMs?: number
  keepForMs?: number
  now?: () => number
  /** Run `fn` after `ms`; returns a cancel function. */
  schedule?: (fn: () => void, ms: number) => () => void
  /** A refresh was billed: for the usage log. */
  onRefresh?: (refresh: { model: string; source: string; usage: TokenUsage }) => void
  /** The usage source a chat's request was made under, captured with the request. */
  source?: () => string
}

/** How one provider's requests are recognised, turned into a refresh, and billed. */
interface Provider {
  refreshMs: number
  keepForMs: number
  /** The refresh for a chat's request, or null when this request is not one to keep. */
  refresh(url: URL, body: Record<string, unknown>, raw: string): { url: string; body: string; model: string } | null
  /** What a refresh's response billed. */
  usage(result: Record<string, unknown>): TokenUsage
}

const defaultSchedule = (fn: () => void, ms: number) => {
  const timer = setTimeout(fn, ms)
  // A kept cache never holds the process open.
  ;(timer as { unref?: () => void }).unref?.()
  return () => clearTimeout(timer)
}

function keepWarm(fetcher: typeof fetch, provider: Provider, options: KeepWarmOptions): typeof fetch {
  const refreshMs = options.refreshMs ?? provider.refreshMs
  const keepForMs = options.keepForMs ?? provider.keepForMs
  const now = options.now ?? Date.now
  const schedule = options.schedule ?? defaultSchedule

  const plan = (key: string, entry: Warm, after: number) => {
    entry.cancel = schedule(() => void refresh(key, entry), Math.max(0, after))
  }

  const refresh = async (key: string, entry: Warm) => {
    if (warm.get(key) !== entry) return
    const started = now()
    if (started - entry.since >= keepForMs) {
      warm.delete(key)
      return
    }
    try {
      const response = await fetcher(entry.url, {
        method: 'POST',
        headers: entry.headers,
        body: entry.body,
        signal: AbortSignal.timeout(60_000),
      })
      if (!response.ok) throw new Error(String(response.status))
      const usage = provider.usage((await response.json()) as Record<string, unknown>)
      options.onRefresh?.({ model: entry.model, source: entry.source, usage })
      // A refresh that read less than half its prompt from the cache found it gone and wrote it again.
      // Twice in a row means the refreshes are not reaching the cache at all.
      const missed = usage.cacheRead * 2 < usage.input + usage.cacheRead + usage.cacheWrite
      if (missed && entry.missed) throw new Error('cache lost twice')
      entry.missed = missed
    } catch {
      // Not tried again: the next message pays as it would have.
      if (warm.get(key) === entry) warm.delete(key)
      return
    }
    if (warm.get(key) === entry) plan(key, entry, refreshMs - (now() - started))
  }

  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    const key = chats.getStore()
    const href = String(input instanceof Request ? input.url : input)
    if (!key || typeof init?.body !== 'string') return fetcher(input, init)
    const url = new URL(href)
    const body = JSON.parse(init.body) as Record<string, unknown>
    const kept = provider.refresh(url, body, init.body)
    if (!kept) return fetcher(input, init)
    const started = now()
    // A request of the chat's own replaces the one kept, whatever becomes of it.
    forgetWarmCache(key)
    const response = await fetcher(input, init)
    if (!response.ok) return response
    const entry: Warm = {
      ...kept,
      headers: new Headers(init.headers),
      source: options.source?.() ?? '',
      since: started,
    }
    warm.set(key, entry)
    plan(key, entry, refreshMs - (now() - started))
    return response
  }) as typeof fetch
}

const number = (value: unknown) => (typeof value === 'number' ? value : 0)

/** Each refresh is logged as usage under its chat's source with `:keep-warm` added, so its cost shows in `sky ai:usage`. */
export function loggedRefreshes(provider: string): KeepWarmOptions {
  return {
    source: currentUsageSource,
    onRefresh: ({ model, source, usage }) =>
      void logAIUsage({
        ts: ZonedDateTime.now().toString(),
        source: `${source || 'ai:chat'}:keep-warm`,
        provider,
        model,
        ...usage,
      }),
  }
}

/** Keep a chat's Claude cache warm between the person's messages. Wraps the provider's fetch. */
export function withAnthropicKeepWarm(fetcher: typeof fetch, options: KeepWarmOptions = {}): typeof fetch {
  return keepWarm(
    fetcher,
    {
      refreshMs: 270_000,
      keepForMs: 30 * 60_000,
      refresh(url, body, raw) {
        if (!url.pathname.endsWith('/messages')) return null
        // Claude refuses `max_tokens: 0` with a thinking budget, a forced tool or a structured output.
        const thinking = body.thinking as { type?: unknown } | undefined
        const choice = body.tool_choice as { type?: unknown } | undefined
        const output = body.output_config as { format?: unknown } | undefined
        if (thinking?.type === 'enabled' || output?.format !== undefined) return null
        if (choice?.type === 'tool' || choice?.type === 'any') return null
        // Nothing marked for the cache, nothing to keep.
        if (!raw.includes('"cache_control"')) return null
        const { stream: _stream, ...rest } = body
        return {
          url: url.href,
          body: JSON.stringify({ ...rest, max_tokens: 0 }),
          model: typeof body.model === 'string' ? body.model : '',
        }
      },
      usage: (result) => {
        const u = (result.usage ?? {}) as Record<string, unknown>
        return {
          input: number(u.input_tokens),
          cacheRead: number(u.cache_read_input_tokens),
          cacheWrite: number(u.cache_creation_input_tokens),
          output: number(u.output_tokens),
        }
      },
    },
    options,
  )
}

/** A chat smaller than this (about 50,000 tokens) gains too little from a refresh to pay for it. */
const GEMINI_MIN_CHARS = 200_000

/** Keep a chat's Gemini cache warm between the person's messages. Wraps the provider's fetch. */
export function withGeminiKeepWarm(fetcher: typeof fetch, options: KeepWarmOptions = {}): typeof fetch {
  return keepWarm(
    fetcher,
    {
      refreshMs: 60_000,
      keepForMs: 15 * 60_000,
      refresh(url, body, raw) {
        const call = /^(.*\/models\/([^/:]+)):(?:streamGenerateContent|generateContent)$/.exec(url.pathname)
        if (!call || raw.length < GEMINI_MIN_CHARS) return null
        // The request's own settings, one token out: other settings miss the cache.
        const generation = (body.generationConfig ?? {}) as Record<string, unknown>
        const refresh = new URL(url)
        refresh.pathname = `${call[1]}:generateContent`
        refresh.search = ''
        return {
          url: refresh.href,
          body: JSON.stringify({ ...body, generationConfig: { ...generation, maxOutputTokens: 1 } }),
          model: call[2]!,
        }
      },
      usage: (result) => {
        const u = (result.usageMetadata ?? {}) as Record<string, unknown>
        const cached = number(u.cachedContentTokenCount)
        return {
          input: Math.max(0, number(u.promptTokenCount) - cached),
          cacheRead: cached,
          cacheWrite: 0,
          output: number(u.candidatesTokenCount) + number(u.thoughtsTokenCount),
        }
      },
    },
    options,
  )
}
