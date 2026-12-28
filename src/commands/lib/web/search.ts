import { z } from 'zod'
import { readWebBody } from './readBody.ts'
import { safeWebUrl } from './safeWebFetch.ts'

const query = z
  .string()
  .trim()
  .min(1)
  .refine((text) => Buffer.byteLength(text) <= 8192, 'Use at most 8192 UTF-8 bytes per query.')
const domain = z
  .string()
  .trim()
  .max(253)
  .refine(
    (entry) => /^-?(?:\.[a-z]+|(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9-]+)(?:\/\S*)?$/i.test(entry),
    'Use a domain or path without a protocol, such as example.com/news or -example.com.',
  )
// Keep the full calendar validation pattern out of the model's schema for each of the four bounds.
const isoDate = z.iso.date()
const dateFilter = z
  .string()
  .refine((value) => isoDate.safeParse(value).success, 'Use a valid YYYY-MM-DD date.')
  .optional()

export const webSearchInput = z.strictObject({
  query: z
    .union([query, z.array(query).min(1).max(5)])
    .describe('One public query or up to five sharing the same filters and ranked result list.'),
  searchType: z
    .enum(['web', 'fast'])
    .optional()
    .describe('Choose fast for simple lookups at lower cost, web (default) for broader research.'),
  maxResults: z
    .number()
    .int()
    .min(1)
    .max(20)
    .optional()
    .describe('Total across all queries. Defaults to five per query, up to 20.'),
  domains: z
    .array(domain)
    .min(1)
    .max(200)
    .optional()
    .describe(
      'Include domains, paths or TLDs. Prefix exclusions with a minus, e.g. ["example.com", "-example.com/archive"]. Omit the scheme and www.',
    ),
  recency: z
    .enum(['hour', 'day', 'week', 'month', 'year'])
    .optional()
    .describe('Rolling publication window. Omit when using publishedAfter or publishedBefore.'),
  publishedAfter: dateFilter.describe('Published on or after YYYY-MM-DD.'),
  publishedBefore: dateFilter.describe('Published before YYYY-MM-DD.'),
  updatedAfter: dateFilter.describe('Last updated on or after YYYY-MM-DD.'),
  updatedBefore: dateFilter.describe('Last updated before YYYY-MM-DD.'),
})

export type WebSearchRequest = z.infer<typeof webSearchInput>
export interface WebSearchOptions {
  apiKey?: string
  request?: (url: string, init: RequestInit) => Promise<Response>
}

export interface WebSearchResult {
  title: string
  url: string
  snippet: string
  publishedDate?: string
  lastUpdated?: string
}

const resultRow = z.object({
  url: z.string(),
  title: z.string().catch(''),
  snippet: z.string().catch(''),
  date: isoDate.optional().catch(undefined),
  last_updated: isoDate.optional().catch(undefined),
})

function failure(code: string, error: string) {
  return { success: false as const, code, error }
}

function httpFailure(status: number) {
  if (status === 401 || status === 403)
    return failure(
      'authentication',
      `Perplexity denied web search (HTTP ${status}). Check PERPLEXITY_API_KEY and account access.`,
    )
  if (status === 429)
    return failure('rate_limited', 'Perplexity rate-limited web search (HTTP 429). Wait before trying again.')
  if (status === 400 || status === 422)
    return failure('invalid_request', `Perplexity rejected the search (HTTP ${status}). Check the queries and filters.`)
  return failure('search_failed', `Perplexity web search failed (HTTP ${status}). Try again later.`)
}

// Keep the tool's ISO calendar dates independent of the host time zone.
function providerDate(iso?: string) {
  if (!iso) return undefined
  const [year, month, day] = iso.split('-')
  return `${month}/${day}/${year}`
}

function invalidResponse() {
  return failure('invalid_response', 'Perplexity returned an unreadable search response. Try again later.')
}

function searchResults(data: unknown, limit: number) {
  if (
    !data ||
    typeof data !== 'object' ||
    ('error' in data && data.error) ||
    !('results' in data) ||
    !Array.isArray(data.results)
  )
    return invalidResponse()
  const seen = new Set<string>()
  const results: WebSearchResult[] = []
  for (const row of data.results) {
    const parsed = resultRow.safeParse(row)
    if (!parsed.success) continue
    const { url, title, snippet, date, last_updated } = parsed.data
    // Keep the first ranked link, including its original section anchor, for Chat's citations.
    let key: string
    try {
      key = safeWebUrl(url).href
    } catch {
      continue
    }
    if (seen.has(key)) continue
    seen.add(key)
    results.push({
      title,
      url,
      snippet,
      ...(date && { publishedDate: date }),
      ...(last_updated && { lastUpdated: last_updated }),
    })
    if (results.length === limit) break
  }
  return data.results.length && !results.length ? invalidResponse() : results
}

/** One Perplexity Search request per batch. Only a successful search with no matches returns an empty array. */
export async function searchWeb(
  input: WebSearchRequest,
  { apiKey, request = fetch }: WebSearchOptions,
  signal?: AbortSignal,
) {
  signal?.throwIfAborted()
  const parsed = webSearchInput.safeParse(input)
  if (!parsed.success) {
    const issue = parsed.error.issues[0]!
    return failure('invalid_request', `Check web search field ${issue.path.join('.') || 'input'}. ${issue.message}`)
  }
  const {
    query,
    searchType,
    maxResults,
    domains,
    recency,
    publishedAfter,
    publishedBefore,
    updatedAfter,
    updatedBefore,
  } = parsed.data
  if (recency && (publishedAfter || publishedBefore))
    return failure('invalid_request', 'Choose either recency or publication dates for web search.')
  if (publishedAfter && publishedBefore && publishedAfter > publishedBefore)
    return failure('invalid_request', 'publishedAfter must be no later than publishedBefore.')
  if (updatedAfter && updatedBefore && updatedAfter > updatedBefore)
    return failure('invalid_request', 'updatedAfter must be no later than updatedBefore.')
  if (!apiKey?.trim()) return failure('missing_key', 'Set PERPLEXITY_API_KEY to enable web search.')

  const limit = maxResults ?? (Array.isArray(query) ? Math.min(20, query.length * 5) : 5)
  const timeout = AbortSignal.timeout(15_000)
  const combined = signal ? AbortSignal.any([signal, timeout]) : timeout
  try {
    const response = await request('https://api.perplexity.ai/search', {
      method: 'POST',
      headers: { Authorization: `Bearer ${apiKey.trim()}`, 'Content-Type': 'application/json' },
      redirect: 'error',
      signal: combined,
      body: JSON.stringify({
        query,
        search_type: searchType,
        max_results: limit,
        // A larger batch should spread the same snippet budget across more sources.
        max_tokens_per_page: Math.min(1000, Math.floor(5000 / limit)),
        search_domain_filter: domains,
        search_recency_filter: recency,
        search_after_date_filter: providerDate(publishedAfter),
        search_before_date_filter: providerDate(publishedBefore),
        last_updated_after_filter: providerDate(updatedAfter),
        last_updated_before_filter: providerDate(updatedBefore),
      }),
    })
    combined.throwIfAborted()
    if (!response.ok) {
      await response.body?.cancel()
      return httpFailure(response.status)
    }
    const { text, truncated } = await readWebBody(response, 1_000_000, combined)
    return truncated ? invalidResponse() : searchResults(JSON.parse(text), limit)
  } catch (error) {
    signal?.throwIfAborted()
    if (timeout.aborted) return failure('timeout', 'Perplexity web search timed out. Try again later.')
    if (error instanceof SyntaxError) return invalidResponse()
    return failure('search_failed', 'Could not reach Perplexity for web search. Check the connection and try again.')
  }
}
