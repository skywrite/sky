import { spyOn } from 'bun:test'
import { createOpenAI } from '@ai-sdk/openai'
import { GoogleClient, WORKSPACE_MIME, saveAccountTokens } from '#lib/google/mod.ts'
import { TestSecretsProvider } from '#lib/secrets/TestSecretsProvider.ts'
import { getProfile, resolveProfile } from '#shared/ai/models.ts'
import { assert, test } from '#test'
import { createAgentTools, createMissionState } from './tools.ts'

const THUMBNAIL_HOST = 'https://example.com/'

/**
 * A deck whose write succeeds, whose slides render to their own id as image
 * bytes, and whose reviewer finds a defect on exactly one slide. `gone` is a
 * slide Google no longer has.
 */
async function deckTools() {
  const events: string[] = []
  const secrets = new TestSecretsProvider()
  await saveAccountTokens(secrets, 'jane@example.com', { refreshToken: 'rt', accessToken: 'at', scopes: [] })
  const client = new GoogleClient({
    secrets,
    email: 'jane@example.com',
    client: { clientId: 'id', clientSecret: 'sec' },
    sleep: async () => {},
    fetchFn: (async (input: RequestInfo | URL) => {
      const url = new URL(String(input))
      if (url.pathname === '/v1/presentations/deck1:batchUpdate') {
        events.push('write')
        return Response.json({ replies: [{}, {}] })
      }
      if (url.pathname === '/drive/v3/files/deck1') {
        return Response.json({ id: 'deck1', name: 'Atlas pitch', mimeType: WORKSPACE_MIME.slides })
      }
      const thumbnail = /^\/v1\/presentations\/deck1\/pages\/([^/]+)\/thumbnail$/.exec(url.pathname)
      if (thumbnail) {
        events.push(`render ${thumbnail[1]}`)
        if (thumbnail[1] === 'gone') {
          return Response.json({ error: { code: 404, message: 'Slide not found' } }, { status: 404 })
        }
        return Response.json({ contentUrl: `${THUMBNAIL_HOST}${thumbnail[1]}.png` })
      }
      throw new Error(`Unexpected Google API request: ${url.pathname}`)
    }) as typeof fetch,
  })
  const crowded = Buffer.from('slide-2').toString('base64')
  const provider = createOpenAI({
    apiKey: 'mock-api-key',
    fetch: (async (_url: RequestInfo | URL, init?: RequestInit) => {
      const text = String(init?.body).includes(crowded) ? '- body at bottom: last bullet is clipped' : 'OK'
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
  const log: string[] = []
  const tools = createAgentTools({
    client,
    log: (line) => log.push(line),
    state: createMissionState(),
    missionModel: {
      ...resolveProfile(getProfile('default-gpt-6.1-sol-ultrafast'), { effort: 'medium' }),
      model: provider('gpt-6.1-sol'),
    },
    critiquePrompt: 'Review this slide.',
    deckCritiquePrompt: 'Review this deck.',
    docCritiquePrompt: 'Review this document.',
  })
  // Each thumbnail's bytes are its slide id, so the reviewer can tell slides apart.
  const thumbnails = spyOn(globalThis, 'fetch').mockImplementation((async (input: RequestInfo | URL) => {
    const url = String(input)
    if (!url.startsWith(THUMBNAIL_HOST)) throw new Error('Unexpected external request')
    return new Response(Buffer.from(url.slice(THUMBNAIL_HOST.length, -'.png'.length)))
  }) as typeof fetch)
  return { tools, log, events, restore: () => thumbnails.mockRestore() }
}

const REQUESTS = [
  { createSlide: { objectId: 'slide-3', slideLayoutReference: { predefinedLayout: 'BLANK' } } },
  { createShape: { objectId: 'slide-3-title', shapeType: 'TEXT_BOX' } },
]

test('batch_update_slides reviews the named slides with the write', async () => {
  const { tools, log, events, restore } = await deckTools()
  try {
    const result = await tools.batch_update_slides.execute({
      presentationId: 'deck1',
      requests: REQUESTS,
      inspect: ['slide-1', 'slide-2', 'gone', 'slide-1'],
    })
    if (typeof result === 'string') throw new Error(result)
    const reviews = (result as { reviews: Array<Record<string, string>> }).reviews

    assert({
      given: 'a write naming a clean slide, a crowded slide, a slide that no longer exists, and a repeat',
      should: 'apply once, then return one review per slide in the order they were named',
      actual: {
        applied: result.applied,
        reviews: reviews.map((review) => [review.slideObjectId, review.critique ?? 'not reviewed']),
      },
      expected: {
        applied: 2,
        reviews: [
          ['slide-1', 'OK'],
          ['slide-2', '- body at bottom: last bullet is clipped'],
          ['gone', 'not reviewed'],
        ],
      },
    })

    assert({
      given: 'the slide Google could not render',
      should: 'say the write landed and must not be sent again',
      actual: [
        reviews[2]!.notReviewed!.includes('Slide not found'),
        reviews[2]!.notReviewed!.includes('do not resend the batch'),
      ],
      expected: [true, true],
    })

    assert({
      given: 'the order of calls to Google',
      should: 'write before any slide is rendered, and render each named slide once',
      actual: { first: events[0], renders: events.slice(1).toSorted() },
      expected: { first: 'write', renders: ['render gone', 'render slide-1', 'render slide-2'] },
    })

    assert({
      given: 'the progress feed',
      should: 'say how the reviewed slides came out',
      actual: log.at(-1),
      expected: 'Looked at 3 slide(s): 1 OK, 1 with issues, 1 not reviewed',
    })
  } finally {
    restore()
  }
})

test('batch_update_slides looks at nothing unless asked, and rejects a bad list before writing', async () => {
  const { tools, events, restore } = await deckTools()
  try {
    const plain = await tools.batch_update_slides.execute({ presentationId: 'deck1', requests: REQUESTS })
    const empty = await tools.batch_update_slides.execute({ presentationId: 'deck1', requests: REQUESTS, inspect: [] })
    const writesBefore = events.length
    const bad = await tools.batch_update_slides.execute({
      presentationId: 'deck1',
      requests: REQUESTS,
      inspect: 'slide-1' as unknown as string[],
    })

    assert({
      given: 'a write with no inspect list, one with an empty list, and one whose list is not a list',
      should: 'apply the first two without rendering anything and refuse the third without writing',
      actual: { plain, empty, events: events.slice(0, writesBefore), bad, wroteForBad: events.length > writesBefore },
      expected: {
        plain: { applied: 2 },
        empty: { applied: 2 },
        events: ['write', 'write'],
        bad: 'Error: inspect must be a list of slide objectIds',
        wroteForBad: false,
      },
    })
  } finally {
    restore()
  }
})

test('inspect_deck_visually keeps slides in deck order while rendering them together', async () => {
  const requests: string[] = []
  const secrets = new TestSecretsProvider()
  await saveAccountTokens(secrets, 'jane@example.com', { refreshToken: 'rt', accessToken: 'at', scopes: [] })
  const slideIds = ['slide-1', 'slide-2', 'slide-3']
  const client = new GoogleClient({
    secrets,
    email: 'jane@example.com',
    client: { clientId: 'id', clientSecret: 'sec' },
    fetchFn: (async (input: RequestInfo | URL) => {
      const url = new URL(String(input))
      if (url.pathname === '/v1/presentations/deck1') {
        return Response.json({ presentationId: 'deck1', slides: slideIds.map((objectId) => ({ objectId })) })
      }
      const thumbnail = /\/pages\/([^/]+)\/thumbnail$/.exec(url.pathname)
      if (thumbnail) {
        // The first slide answers last, so order cannot come from arrival.
        for (let turn = 0; turn < (thumbnail[1] === 'slide-1' ? 20 : 1); turn++) await Promise.resolve()
        return Response.json({ contentUrl: `${THUMBNAIL_HOST}${thumbnail[1]}.png` })
      }
      throw new Error(`Unexpected Google API request: ${url.pathname}`)
    }) as typeof fetch,
  })
  const provider = createOpenAI({
    apiKey: 'mock-api-key',
    fetch: (async (_url: RequestInfo | URL, init?: RequestInit) => {
      requests.push(String(init?.body))
      return Response.json({
        id: 'review-test',
        model: 'gpt-6.1-sol',
        output: [
          {
            type: 'message',
            role: 'assistant',
            id: 'review-message',
            content: [{ type: 'output_text', text: 'OK', annotations: [] }],
          },
        ],
      })
    }) as typeof fetch,
  })
  const tools = createAgentTools({
    client,
    log: () => {},
    state: createMissionState(),
    missionModel: {
      ...resolveProfile(getProfile('default-gpt-6.1-sol-ultrafast'), { effort: 'medium' }),
      model: provider('gpt-6.1-sol'),
    },
    critiquePrompt: 'Review this slide.',
    deckCritiquePrompt: 'Review this deck.',
    docCritiquePrompt: 'Review this document.',
  })
  const thumbnails = spyOn(globalThis, 'fetch').mockImplementation((async (input: RequestInfo | URL) => {
    const url = String(input)
    return new Response(Buffer.from(url.slice(THUMBNAIL_HOST.length, -'.png'.length)))
  }) as typeof fetch)
  try {
    const result = await tools.inspect_deck_visually.execute({ presentationId: 'deck1' })
    const body = JSON.parse(requests[0]!) as { input: Array<{ content: Array<Record<string, string>> }> }
    const parts = body.input.flatMap((message) => message.content)

    assert({
      given: 'three slides whose pictures arrive out of order',
      should: 'show the reviewer each picture under its own slide label, in deck order',
      actual: {
        result,
        shown: parts.map((part) =>
          part.type === 'input_image'
            ? Buffer.from(part.image_url!.split(',')[1]!, 'base64').toString()
            : part.text!.split(':')[0],
        ),
      },
      expected: {
        result: { critique: 'OK', slidesReviewed: slideIds },
        shown: [
          'Slide 1 (slide-1)',
          'slide-1',
          'Slide 2 (slide-2)',
          'slide-2',
          'Slide 3 (slide-3)',
          'slide-3',
          'Review this deck.',
        ],
      },
    })
  } finally {
    thumbnails.mockRestore()
  }
})
