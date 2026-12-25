import { spyOn } from 'bun:test'
import { createOpenAI } from '@ai-sdk/openai'
import { GoogleClient, WORKSPACE_MIME, saveAccountTokens } from '#lib/google/mod.ts'
import { TestSecretsProvider } from '#lib/secrets/TestSecretsProvider.ts'
import { getProfile, resolveProfile } from '#shared/ai/models.ts'
import { assert, test } from '#test'
import { createAgentTools, createMissionState } from './tools.ts'

const THUMBNAIL_HOST = 'https://example.com/'
const CREATIVE_PROMPT = 'Give a blind creative assessment.'
const PASS = {
  firstFocus: 'The large heading',
  takeaway: 'One workspace for the team',
  verdict: 'pass',
  reason: 'The heading establishes the subject immediately.',
  change: '',
}
const REDESIGN = {
  firstFocus: 'Three equal panels',
  takeaway: 'The slide lists capacity figures.',
  verdict: 'redesign',
  reason: 'Equal panels make the viewer calculate the shortfall.',
  change: 'Replace the panels with two aligned bars and label the gap.',
}

/**
 * A deck whose write succeeds, whose slides render to their own id as image
 * bytes, and whose reviewer finds a defect on exactly one slide. `gone` is a
 * slide Google no longer has.
 */
async function deckTools(creativeReplies: string[] = []) {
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
      const body = String(init?.body)
      const text = body.includes(CREATIVE_PROMPT)
        ? (creativeReplies.shift() ??
          JSON.stringify(body.includes(crowded) ? PASS : { ...REDESIGN, verdict: 'revise', change: 'Label the gap.' }))
        : body.includes(crowded)
          ? '- body at bottom: last bullet is clipped'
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
  const log: string[] = []
  const state = createMissionState()
  const tools = createAgentTools({
    client,
    log: (line) => log.push(line),
    state,
    missionModel: {
      ...resolveProfile(getProfile('default-gpt-6.1-sol-ultrafast'), { effort: 'medium' }),
      model: provider('gpt-6.1-sol'),
    },
    critiquePrompt: 'Review this slide.',
    creativePrompt: CREATIVE_PROMPT,
    deckCritiquePrompt: 'Review this deck.',
    docCritiquePrompt: 'Review this document.',
  })
  // Each thumbnail's bytes are its slide id, so the reviewer can tell slides apart.
  const thumbnails = spyOn(globalThis, 'fetch').mockImplementation((async (input: RequestInfo | URL) => {
    const url = String(input)
    if (!url.startsWith(THUMBNAIL_HOST)) throw new Error('Unexpected external request')
    return new Response(Buffer.from(url.slice(THUMBNAIL_HOST.length, -'.png'.length)))
  }) as typeof fetch)
  return { tools, log, events, state, restore: () => thumbnails.mockRestore() }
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
    const reviews = result.reviews!

    assert({
      given: 'a write naming a clean slide, a crowded slide, a slide that no longer exists, and a repeat',
      should: 'apply once, then return one review per slide in the order they were named',
      actual: {
        applied: result.applied,
        reviews: reviews.map((review) => [
          review.slideObjectId,
          'critique' in review ? review.critique : 'not reviewed',
          review.creative.verdict,
        ]),
      },
      expected: {
        applied: 2,
        reviews: [
          ['slide-1', 'OK', 'revise'],
          ['slide-2', '- body at bottom: last bullet is clipped', 'pass'],
          ['gone', 'not reviewed', 'unreviewed'],
        ],
      },
    })

    const unavailable = reviews[2]!
    assert({
      given: 'the slide Google could not render',
      should: 'say the write landed and must not be sent again',
      actual: [
        'notReviewed' in unavailable && unavailable.notReviewed.includes('Slide not found'),
        'notReviewed' in unavailable && unavailable.notReviewed.includes('do not resend the batch'),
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
      actual: log.slice(-2),
      expected: [
        'Slide layout — 1 OK, 1 with issues, 1 not reviewed',
        'Creative review — 1 pass, 1 revise, 1 unreviewed',
      ],
    })
  } finally {
    restore()
  }
})

test('an incomplete creative check can be recovered without another write', async () => {
  const { tools, events, state, restore } = await deckTools([
    'OK',
    JSON.stringify({ ...REDESIGN, change: '' }),
    JSON.stringify(REDESIGN),
    JSON.stringify(PASS),
  ])
  try {
    const target = { presentationId: 'deck1', slideObjectId: 'slide-3' }
    const report = () => state.creativeReviews.finishReport('Updated.')
    const write = await tools.batch_update_slides.execute({
      presentationId: target.presentationId,
      requests: REQUESTS,
      inspect: [target.slideObjectId],
    })
    if (typeof write === 'string') throw new Error(write)
    const missing = report()
    const incomplete = await tools.inspect_slide_visually.execute(target)
    const recovered = await tools.inspect_slide_visually.execute(target)
    const rejected = report()
    const question = await tools.inspect_slide_visually.execute({ ...target, purpose: 'Read the heading.' })
    await tools.inspect_slide_visually.execute(target)
    assert({
      given: 'malformed output, a redesign with no change, then a valid rejection and two read-only inspections',
      should: 'keep the applied write, recover the missing verdict and require a real fix to clear the rejection',
      actual: [
        write.applied,
        write.reviews?.[0]?.creative.verdict,
        missing.includes('unreviewed'),
        typeof incomplete === 'object' && 'creative' in incomplete && incomplete.creative.verdict,
        typeof recovered === 'object' && 'creative' in recovered && recovered.creative.verdict,
        rejected.includes(REDESIGN.change),
        question,
        report() === rejected,
        events.filter((event) => event === 'write').length,
      ],
      expected: [2, 'unreviewed', true, 'unreviewed', 'redesign', true, { critique: 'OK' }, true, 1],
    })
    await tools.batch_update_slides.execute({
      presentationId: target.presentationId,
      requests: [{ deleteObject: { objectId: target.slideObjectId } }],
    })
    assert({
      given: 'the slide has since been removed',
      should: 'leave its obsolete correction out of the report',
      actual: report(),
      expected: 'Updated.',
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
    creativePrompt: CREATIVE_PROMPT,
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

/**
 * A Google account where a new deck can be created and written to. Each
 * slide renders to its own id, and the reviewer objects to slide two until
 * it is sent again.
 */
async function composeTools(slideIds = ['s1', 's2']) {
  const writes: string[][] = []
  const creativeCalls: string[] = []
  const secrets = new TestSecretsProvider()
  await saveAccountTokens(secrets, 'jane@example.com', { refreshToken: 'rt', accessToken: 'at', scopes: [] })
  const client = new GoogleClient({
    secrets,
    email: 'jane@example.com',
    client: { clientId: 'id', clientSecret: 'sec' },
    sleep: async () => {},
    fetchFn: (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input))
      if (url.pathname === '/v1/presentations' && init?.method === 'POST') {
        return Response.json({ presentationId: 'deck9', title: 'Atlas pitch', slides: [{ objectId: 'p' }] })
      }
      if (url.pathname === '/v1/presentations/deck9:batchUpdate') {
        const requests = (JSON.parse(String(init?.body)) as { requests: Array<Record<string, { objectId: string }>> })
          .requests
        writes.push(requests.map((request) => `${Object.keys(request)[0]} ${Object.values(request)[0]!.objectId}`))
        return Response.json({ replies: requests.map(() => ({})) })
      }
      const thumbnail = /^\/v1\/presentations\/deck9\/pages\/([^/]+)\/thumbnail$/.exec(url.pathname)
      if (thumbnail) return Response.json({ contentUrl: `${THUMBNAIL_HOST}${thumbnail[1]}.png` })
      if (url.pathname === '/v1/presentations/deck9') {
        return Response.json({
          presentationId: 'deck9',
          title: 'Atlas pitch',
          slides: slideIds.map((id) => ({
            objectId: `slide-${id}`,
            slideProperties: { notesPage: { notesProperties: { speakerNotesObjectId: `notes-${id}` } } },
          })),
        })
      }
      throw new Error(`Unexpected Google API request: ${init?.method ?? 'GET'} ${url.pathname}`)
    }) as typeof fetch,
  })
  let looksAtSlideTwo = 0
  const crowded = Buffer.from('slide-s2').toString('base64')
  const provider = createOpenAI({
    apiKey: 'mock-api-key',
    fetch: (async (_url: RequestInfo | URL, init?: RequestInit) => {
      const body = String(init?.body)
      const creative = body.includes(CREATIVE_PROMPT)
      if (creative) creativeCalls.push(body)
      const flawed = !creative && body.includes(crowded) && ++looksAtSlideTwo === 1
      const weak = body.includes(Buffer.from('slide-gap').toString('base64')) && writes.length === 1
      const text = creative
        ? JSON.stringify(weak ? REDESIGN : PASS)
        : flawed
          ? '- title at top: runs off the slide'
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
  const log: string[] = []
  const state = createMissionState()
  const tools = createAgentTools({
    client,
    log: (line) => log.push(line),
    state,
    missionModel: {
      ...resolveProfile(getProfile('default-gpt-6.1-sol-ultrafast'), { effort: 'medium' }),
      model: provider('gpt-6.1-sol'),
    },
    critiquePrompt: 'Review this slide.',
    creativePrompt: CREATIVE_PROMPT,
    deckCritiquePrompt: 'Review this deck.',
    docCritiquePrompt: 'Review this document.',
  })
  const thumbnails = spyOn(globalThis, 'fetch').mockImplementation((async (input: RequestInfo | URL) => {
    const url = String(input)
    if (!url.startsWith(THUMBNAIL_HOST)) throw new Error('Unexpected external request')
    return new Response(Buffer.from(url.slice(THUMBNAIL_HOST.length, -'.png'.length)))
  }) as typeof fetch)
  return { tools, log, state, writes, creativeCalls, restore: () => thumbnails.mockRestore() }
}

const TITLE = { font: 'Inter', size: 30, color: '#FFFFFF' }

test('a blind creative rejection survives a clean layout until the replacement is reviewed', async () => {
  const { tools, state, writes, creativeCalls, restore } = await composeTools(['gap', 'intro'])
  try {
    const built = await tools.compose_slides.execute({
      title: 'Atlas capacity',
      slides: [
        { id: 'gap', els: [{ text: 'Original capacity figures', at: [48, 48, 520, 44] }] },
        { id: 'intro', els: [{ text: 'One workspace', at: [48, 48, 520, 44] }] },
      ],
    })
    const report = state.creativeReviews.finishReport('Created the deck.')
    assert({
      given: 'a render that passes layout while the creative editor misses the point',
      should: 'return a redesign decision and retain its correction in the report even when the author omits it',
      actual: [
        typeof built === 'object' && built.slides,
        report.includes(REDESIGN.change),
        report.includes('#slide=id.slide-gap'),
        report.includes('slide-intro'),
        creativeCalls.length,
        creativeCalls.some((call) => /Atlas capacity|Original capacity figures|Review this slide/.test(call)),
      ],
      expected: [
        [
          { id: 'gap', objectId: 'slide-gap', layout: 'OK', creative: REDESIGN },
          { id: 'intro', objectId: 'slide-intro', layout: 'OK', creative: PASS },
        ],
        true,
        true,
        false,
        2,
        false,
      ],
    })
    await tools.compose_slides.execute({
      presentationId: 'deck9',
      slides: [
        {
          id: 'gap',
          notes: 'Private speaker guidance.',
          els: [
            { text: '25 units short', at: [48, 48, 520, 44] },
            { box: '', at: [48, 120, 400, 28], fill: '#123456' },
            { box: '', at: [48, 172, 300, 28], fill: '#123456' },
          ],
        },
      ],
    })
    assert({
      given: 'a new composition under the rejected slide ID',
      should: 'review only that slide from scratch, omit the prior feedback and notes, and clear the finding on a pass',
      actual: [
        creativeCalls.length,
        creativeCalls.at(-1)!.includes(REDESIGN.reason),
        creativeCalls.at(-1)!.includes('Private speaker guidance'),
        writes[1]?.slice(0, 2),
        state.creativeReviews.finishReport('Created the deck.'),
      ],
      expected: [3, false, false, ['deleteObject slide-gap', 'createSlide slide-gap'], 'Created the deck.'],
    })
  } finally {
    restore()
  }
})

test('compose_slides builds a described deck in one call and returns each slide reviewed', async () => {
  const { tools, log, state, writes, restore } = await composeTools()
  try {
    const built = await tools.compose_slides.execute({
      title: 'Atlas pitch',
      styles: { title: TITLE },
      slides: [
        { id: 's1', notes: 'Open warmly.', els: [{ text: 'One workspace', s: 'title', at: [48, 60, 520, 44] }] },
        { id: 's2', els: [{ text: 'A title far too long for its box', s: 'title', at: [48, 60, 200, 44] }] },
      ],
    })

    assert({
      given: 'a new deck described as two slides',
      should: 'return the deck with one review per slide, in order',
      actual: built,
      expected: {
        presentationId: 'deck9',
        url: 'https://docs.google.com/presentation/d/deck9/edit',
        slides: [
          { id: 's1', objectId: 'slide-s1', layout: 'OK', creative: PASS },
          { id: 's2', objectId: 'slide-s2', layout: '- title at top: runs off the slide', creative: PASS },
        ],
      },
    })

    assert({
      given: 'the writes to Google',
      should: 'build both slides in one write that ends by removing the blank slide, then write the notes',
      actual: writes.map((write) => [write[0], write.at(-1), write.length]),
      expected: [
        ['createSlide slide-s1', 'deleteObject p', 11],
        ['insertText notes-s1', 'insertText notes-s1', 1],
      ],
    })

    assert({
      given: 'the mission record and the progress feed',
      should: 'count the deck as created and say how the build and the looks came out',
      actual: {
        files: state.files.map((file) => [file.id, file.title, file.kind, file.action]),
        log: log.map((line) => line.replace(/ — https:\S+/, '')),
      },
      expected: {
        files: [['deck9', 'Atlas pitch', 'slides', 'created']],
        log: [
          'Created "Atlas pitch"',
          'Composed 2 slide(s) in "Atlas pitch"',
          'Slide layout — 1 OK, 1 with issues',
          'Creative review — 2 pass',
        ],
      },
    })

    const fixed = await tools.compose_slides.execute({
      presentationId: 'deck9',
      slides: [{ id: 's2', els: [{ text: 'A shorter title', s: 'title', at: [48, 60, 520, 44] }] }],
    })

    assert({
      given: 'the flawed slide sent again under its id, without repeating the styles',
      should: 'replace it where it sits using the remembered style, and review only that slide',
      actual: { fixed, write: writes.at(-1)!.slice(0, 2), files: state.files.length },
      expected: {
        fixed: {
          presentationId: 'deck9',
          url: 'https://docs.google.com/presentation/d/deck9/edit',
          slides: [{ id: 's2', objectId: 'slide-s2', layout: 'OK', creative: PASS }],
        },
        write: ['deleteObject slide-s2', 'createSlide slide-s2'],
        files: 1,
      },
    })
  } finally {
    restore()
  }
})

test('compose_slides reports a broken description without building it', async () => {
  const { tools, writes, restore } = await composeTools()
  try {
    const both = await tools.compose_slides.execute({ title: 'Atlas pitch', presentationId: 'deck9', slides: [] })
    const neither = await tools.compose_slides.execute({ slides: [] })
    const partial = await tools.compose_slides.execute({
      presentationId: 'deck9',
      styles: { title: TITLE },
      slides: [
        { id: 's1', els: [{ text: 'Fine', s: 'title', at: [48, 60, 520, 44] }] },
        { id: 's3', els: [{ text: 'Misspelled style', s: 'tittle', at: [48, 60, 520, 44] }] },
      ],
    })

    assert({
      given: 'a call naming both a title and a deck, and one naming neither',
      should: 'refuse both before touching Google',
      actual: [both, neither],
      expected: [
        'Error: pass exactly one of title (a new deck) or presentationId (an existing deck)',
        'Error: pass exactly one of title (a new deck) or presentationId (an existing deck)',
      ],
    })

    assert({
      given: 'two slides for an existing deck, the second using a style that was never defined',
      should: 'build and review the first, and say what is wrong with the second and where to send it again',
      actual: { partial, writes: writes.length },
      expected: {
        partial: {
          presentationId: 'deck9',
          url: 'https://docs.google.com/presentation/d/deck9/edit',
          slides: [{ id: 's1', objectId: 'slide-s1', layout: 'OK', creative: PASS }],
          notBuilt: [
            {
              id: 's3',
              problems: ['element 1: unknown style "tittle" (styles: title)'],
              resend: 'send this slide again with after: "s2"',
            },
          ],
        },
        writes: 1,
      },
    })
  } finally {
    restore()
  }
})
