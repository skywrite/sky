import { assert, test } from '#test'
import { searchWeb, type WebSearchRequest } from './search.ts'

const apiKey = 'test-search-key'
const query = 'Atlas release notes'

test('web search preserves single queries and bounds the combined results of a batch', async () => {
  const requests: unknown[] = []
  const options = {
    apiKey,
    request: async (_url: string, init: RequestInit) => {
      requests.push(JSON.parse(String(init.body)))
      return Response.json({ results: [] })
    },
  }
  const batch = [query, 'Atlas manual', 'Atlas roadmap', 'Atlas support', 'Atlas issues']
  await searchWeb({ query }, options)
  await searchWeb({ query: batch }, options)
  assert({
    given: 'a legacy search and a five-query batch with no overrides',
    should: 'send one request each, keeping five single-query results and budgeting snippets across 20 batch results',
    actual: requests,
    expected: [
      { query, max_results: 5, max_tokens_per_page: 1000 },
      { query: batch, max_results: 20, max_tokens_per_page: 250 },
    ],
  })
})

test('web search passes publication and modification dates to Perplexity as calendar dates', async () => {
  let sent: unknown
  await searchWeb(
    {
      query,
      publishedAfter: '2024-02-29',
      publishedBefore: '2024-04-01',
      updatedAfter: '2024-05-11',
      updatedBefore: '2024-12-31',
    },
    {
      apiKey,
      request: async (_url, init) => {
        sent = JSON.parse(String(init.body))
        return Response.json({ results: [] })
      },
    },
  )
  assert({
    given: 'a leap day and separate bounds on the last update',
    should: 'convert all four filters without changing the day',
    actual: sent,
    expected: {
      query,
      max_results: 5,
      max_tokens_per_page: 1000,
      search_after_date_filter: '02/29/2024',
      search_before_date_filter: '04/01/2024',
      last_updated_after_filter: '05/11/2024',
      last_updated_before_filter: '12/31/2024',
    },
  })
})

test('web search refuses invalid requests without dropping filters or spending a search', async () => {
  let calls = 0
  const invalid: WebSearchRequest[] = [
    { query: ' ' },
    { query: [] },
    { query: [query, '  '] },
    { query: Array(6).fill(query) },
    { query: '🧭'.repeat(2049) },
    { query, domains: ['-'] },
    { query, domains: Array(201).fill('example.com') },
    { query, domains: ['example.com/' + 'a'.repeat(242)] },
    { query, maxResults: 0 },
    { query, maxResults: 21 },
    { query, maxResults: 1.5 },
    { query, publishedAfter: '2023-02-29' },
    { query, updatedBefore: '12/01/2024' },
    { query, recency: 'day', publishedBefore: '2025-01-01' },
    { query, recency: 'month', publishedAfter: '2025-01-01' },
    { query, publishedAfter: '2025-01-02', publishedBefore: '2025-01-01' },
    { query, updatedAfter: '2025-01-02', updatedBefore: '2025-01-01' },
  ]
  const errors = await Promise.all(
    invalid.map((input) =>
      searchWeb(input, {
        apiKey,
        request: async () => {
          calls++
          return Response.json({ results: [] })
        },
      }),
    ),
  )
  assert({
    given: 'invalid batches, byte lengths, domains, counts, calendar dates or conflicting date filters',
    should: 'explain each error locally and make no request',
    actual: [
      calls,
      errors.every((result) => !Array.isArray(result) && result.code === 'invalid_request' && !!result.error),
    ],
    expected: [0, true],
  })
})

test('web search distinguishes no matches from provider and transport failures', async () => {
  const run = (response: Response) => searchWeb({ query }, { apiKey, request: async () => response })
  const results = [
    await run(Response.json({ results: [] })),
    await searchWeb({ query }, {}),
    await run(new Response(apiKey, { status: 401 })),
    await run(new Response(apiKey, { status: 429 })),
    await run(new Response(apiKey, { status: 503 })),
    await run(new Response('incomplete JSON')),
    await run(Response.json({ error: apiKey, results: [] })),
    await run(Response.json({ results: [null, { url: 'file:///mock.txt' }] })),
    await run(Response.json({ results: [], other: 'a'.repeat(1_000_000) })),
    await searchWeb(
      { query },
      {
        apiKey,
        request: async () => {
          throw new Error(apiKey)
        },
      },
    ),
  ]
  assert({
    given: 'missing credentials, provider errors, malformed or oversized responses and a network failure',
    should: 'reserve empty arrays for genuine misses and withhold sensitive error details',
    actual: [
      results.map((result) => (Array.isArray(result) ? result : result.code)),
      JSON.stringify(results).includes(apiKey),
    ],
    expected: [
      [
        [],
        'missing_key',
        'authentication',
        'rate_limited',
        'search_failed',
        'invalid_response',
        'invalid_response',
        'invalid_response',
        'invalid_response',
        'search_failed',
      ],
      false,
    ],
  })
})

test('web search honors cancellation before and during a request', async () => {
  const controller = new AbortController()
  const stopped = new Error('Search stopped')
  let calls = 0
  let interrupted = false
  const options = {
    apiKey,
    request: async (_url: string, init: RequestInit) => {
      calls++
      controller.abort(stopped)
      interrupted = init.signal?.aborted === true
      return Response.json({ results: [] })
    },
  }
  const run = () => searchWeb({ query }, options, controller.signal).catch((error) => error === stopped)
  const first = await run()
  const second = await run()
  assert({
    given: 'a stop during one lookup and before the next',
    should: 'cancel the fetch, propagate the original reason and skip the second request',
    actual: [first, second, interrupted, calls],
    expected: [true, true, true, 1],
  })
})
