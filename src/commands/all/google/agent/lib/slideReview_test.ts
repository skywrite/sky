import { spyOn } from 'bun:test'
import { createOpenAI } from '@ai-sdk/openai'
import { GoogleClient, saveAccountTokens } from '#lib/google/mod.ts'
import { TestSecretsProvider } from '#lib/secrets/TestSecretsProvider.ts'
import { getProfile, resolveProfile } from '#shared/ai/models.ts'
import { assert, test } from '#test'
import { MAX_REVIEWED_SLIDES, inspectListProblem, mapConcurrent, assessSlides } from './slideReview.ts'

test('mapConcurrent keeps input order while running a few at a time', async () => {
  let running = 0
  let mostAtOnce = 0
  const finished: number[] = []
  const results = await mapConcurrent([3, 1, 2, 0, 1], 2, async (waits, index) => {
    running++
    mostAtOnce = Math.max(mostAtOnce, running)
    // Later items finish before earlier ones, so order cannot come from completion.
    for (let turn = 0; turn < waits; turn++) await Promise.resolve()
    running--
    finished.push(index)
    return `slide-${index + 1}`
  })

  assert({
    given: 'five slides that finish out of order, two allowed at once',
    should: 'return every result in the order the slides were named and never exceed the limit',
    actual: { results, mostAtOnce, finishedOutOfOrder: finished.join() !== '0,1,2,3,4' },
    expected: {
      results: ['slide-1', 'slide-2', 'slide-3', 'slide-4', 'slide-5'],
      mostAtOnce: 2,
      finishedOutOfOrder: true,
    },
  })

  assert({
    given: 'no slides',
    should: 'return nothing without running any work',
    actual: await mapConcurrent([], 4, async () => 'never'),
    expected: [],
  })
})

test('inspectListProblem', () => {
  const tooMany = Array.from({ length: MAX_REVIEWED_SLIDES + 1 }, (_, i) => `slide-${i + 1}`)

  assert({
    given: 'no list, a list of slide ids, and a list naming one slide twice',
    should: 'accept all three',
    actual: [inspectListProblem(undefined), inspectListProblem(['slide-1', 'slide-2']), inspectListProblem(['a', 'a'])],
    expected: [null, null, null],
  })

  assert({
    given: 'a bare string, a blank id, and more slides than one write may review',
    should: 'say what is wrong in each case',
    actual: [
      inspectListProblem('slide-1'),
      inspectListProblem(['slide-1', ' ']),
      inspectListProblem(tooMany)?.includes(`${MAX_REVIEWED_SLIDES + 1} > ${MAX_REVIEWED_SLIDES}`),
    ],
    expected: ['inspect must be a list of slide objectIds', 'inspect must be a list of slide objectIds', true],
  })
})

test('assessSlides gives up on a look that outlasts its time, and keeps the rest', async () => {
  const host = 'https://example.com/'
  const secrets = new TestSecretsProvider()
  await saveAccountTokens(secrets, 'jane@example.com', { refreshToken: 'rt', accessToken: 'at', scopes: [] })
  const client = new GoogleClient({
    secrets,
    email: 'jane@example.com',
    client: { clientId: 'id', clientSecret: 'sec' },
    fetchFn: (async (input: RequestInfo | URL) => {
      const slide = /\/pages\/([^/]+)\/thumbnail$/.exec(new URL(String(input)).pathname)
      if (!slide) throw new Error('Unexpected Google API request')
      return Response.json({ contentUrl: `${host}${slide[1]}.png` })
    }) as typeof fetch,
  })
  const stuck = Buffer.from('stuck').toString('base64')
  const provider = createOpenAI({
    apiKey: 'mock-api-key',
    fetch: (async (_url: RequestInfo | URL, init?: RequestInit) => {
      // The reviewer never answers for one slide; it only lets go when told to stop.
      const creative = String(init?.body).includes('Independent review')
      if (String(init?.body).includes(stuck) && !creative) {
        return new Promise<Response>((_, reject) => {
          init?.signal?.addEventListener('abort', () => reject(new Error('stopped')), { once: true })
        })
      }
      const text = creative
        ? JSON.stringify({
            firstFocus: 'Opening line',
            takeaway: 'A new project begins.',
            verdict: 'pass',
            reason: 'One clear headline.',
            change: '',
          })
        : 'OK'
      return Response.json({
        id: 'review-test',
        model: 'gpt-6.1-sol',
        output: [
          {
            type: 'message',
            role: 'assistant',
            id: 'review-message',
            content: [{ type: 'output_text', text, annotations: [] }],
          },
        ],
      })
    }) as typeof fetch,
  })
  const thumbnails = spyOn(globalThis, 'fetch').mockImplementation((async (input: RequestInfo | URL) => {
    const url = String(input)
    return new Response(Buffer.from(url.slice(host.length, -'.png'.length)))
  }) as typeof fetch)
  try {
    const reviews = await assessSlides({
      client,
      model: {
        ...resolveProfile(getProfile('default-gpt-6.1-sol-ultrafast'), { effort: 'medium' }),
        model: provider('gpt-6.1-sol'),
      },
      presentationId: 'deck1',
      slideObjectIds: ['slide-1', 'stuck', 'slide-3'],
      instruction: 'Review this slide.',
      creativePrompt: 'Independent review',
      afterWrite: true,
      budgetMs: 300,
    })

    assert({
      given: 'one layout reviewer that never answers',
      should: 'preserve all completed creative assessments within the same deadline',
      actual: reviews.map((review) => review.creative.verdict),
      expected: ['pass', 'pass', 'pass'],
    })

    assert({
      given: 'three slides to look at after a write, one whose review never answers',
      should: 'return the two finished reviews and say the third ran out of time, without asking for the write again',
      actual: reviews.map((review) =>
        'critique' in review
          ? [review.slideObjectId, review.critique]
          : [
              review.slideObjectId,
              review.notReviewed.includes('ran out of time'),
              review.notReviewed.includes('do not resend the batch'),
            ],
      ),
      expected: [
        ['slide-1', 'OK'],
        ['stuck', true, true],
        ['slide-3', 'OK'],
      ],
    })
  } finally {
    thumbnails.mockRestore()
  }
})
