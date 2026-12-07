import { TestSecretsProvider } from '#lib/secrets/TestSecretsProvider.ts'
import { assert, test } from '#test'
import { GoogleClient } from './client.ts'
import { compileDeck, compileSlide, composeSlides, parseMarks } from './slidesCompose.ts'
import type { SlideSpec, SlidesRequest } from './slidesCompose.ts'
import { saveAccountTokens } from './tokens.ts'

const styles = {
  title: { font: 'Inter', size: 30, color: '#FFFFFF' },
  accent: { color: '#A8F0D0' },
  card: { font: 'Inter', size: 14, color: '#FFFFFF', stroke: '#2A2F3A', strokeWidth: 1 },
}
const deck = { styles, images: { logo: 'https://example.com/logo.png' } }

const kinds = (requests: SlidesRequest[]) => requests.map((request) => Object.keys(request)[0])
/** The body of the one request of `kind` that targets `objectId`. */
function body(requests: SlidesRequest[], kind: string, objectId: string): Record<string, unknown> {
  const found = requests.find((request) => (request[kind] as { objectId?: string } | undefined)?.objectId === objectId)
  if (!found) throw new Error(`no ${kind} for ${objectId}`)
  return found[kind] as Record<string, unknown>
}
const transform = (request: Record<string, unknown>) =>
  (request.elementProperties as { transform: Record<string, number> }).transform

test('parseMarks turns inline marks into plain words and styled ranges', () => {
  const parsed = parseMarks('Atlas for the [[accent|AI economy]] is **live**.', styles)

  assert({
    given: 'a style mark and a bold mark inside one line',
    should: 'drop the marks and place each range where its words now sit',
    actual: parsed,
    expected: {
      text: 'Atlas for the AI economy is live.',
      spans: [
        { start: 14, end: 24, style: styles.accent },
        { start: 28, end: 32, style: { bold: true } },
      ],
      problems: [],
    },
  })

  assert({
    given: 'a mark naming a style that was never defined',
    should: 'say which one',
    actual: parseMarks('[[nope|x]]', styles).problems,
    expected: ['unknown style "nope" in [[nope|…]]'],
  })
})

test('compileSlide turns a text element into a placed, fully styled text box', () => {
  const slide: SlideSpec = {
    id: 's1',
    bg: '#05070D',
    notes: ' Say hello. ',
    els: [{ text: 'Atlas for the [[accent|AI economy]]', s: 'title', at: [48, 60, 520, 90] }],
  }
  const { compiled, problems } = compileSlide(slide, deck, 2)
  const requests = compiled!.requests
  const shape = body(requests, 'createShape', 'slide-s1-e1')

  assert({
    given: 'one slide with a background color, notes and a two-color title',
    should: 'create the slide at its place, then the box, its words, its look, and the accent range',
    actual: {
      problems,
      kinds: kinds(requests),
      index: (requests[0]!.createSlide as { insertionIndex: number }).insertionIndex,
      origins: [...new Set(compiled!.origins)],
      notes: compiled!.notes,
    },
    expected: {
      problems: [],
      kinds: [
        'createSlide',
        'updatePageProperties',
        'createShape',
        'insertText',
        'updateTextStyle',
        'updateParagraphStyle',
        'updateTextStyle',
      ],
      index: 2,
      origins: ['the slide itself', 'bg', 'element 1'],
      notes: 'Say hello.',
    },
  })

  assert({
    given: 'a box at [48, 60, 520, 90] points',
    should: "be a text box at Google's units for that place and size",
    actual: {
      type: shape.shapeType,
      x: transform(shape).translateX,
      y: transform(shape).translateY,
      width: (shape.elementProperties as { size: { width: { magnitude: number } } }).size.width.magnitude,
    },
    expected: { type: 'TEXT_BOX', x: 609600, y: 762000, width: 6604000 },
  })

  assert({
    given: 'the words and their marked range',
    should: 'insert the plain words, style all of them, align left, then color only the marked range',
    actual: {
      text: (requests[3]!.insertText as { text: string }).text,
      baseFields: (requests[4]!.updateTextStyle as { fields: string }).fields,
      alignment: (requests[5]!.updateParagraphStyle as { style: { alignment: string } }).style.alignment,
      range: (requests[6]!.updateTextStyle as { textRange: unknown }).textRange,
    },
    expected: {
      text: 'Atlas for the AI economy',
      baseFields: 'fontFamily,fontSize,foregroundColor,bold,italic',
      alignment: 'START',
      range: { type: 'FIXED_RANGE', startIndex: 14, endIndex: 24 },
    },
  })
})

test('compileSlide states every shape look and attaches lines to the facing sides', () => {
  const slide: SlideSpec = {
    id: 's2',
    els: [
      { round: 'Pay in', s: 'card', id: 'a', at: [40, 280, 90, 70] },
      { line: ['a', 'b'], stroke: '#3B4252' },
      { round: 'Hold', s: 'card', id: 'b', at: [150, 280, 90, 70] },
      { oval: '', id: 'dot', at: [300, 100, 10, 10], fill: '#A8F0D0' },
      {
        line: [
          [400, 200],
          [300, 150],
        ],
        stroke: '#3B4252',
        strokeWidth: 2,
        arrow: true,
      },
      { image: 'logo', at: [660, 30, 24, 24] },
    ],
  }
  const { compiled, problems } = compileSlide(slide, deck, 0)
  const requests = compiled!.requests
  const connector = body(requests, 'createLine', 'slide-s2-e2')
  const free = body(requests, 'createLine', 'slide-s2-e5')

  assert({
    given: 'an outlined card with no fill and a filled dot with no outline',
    should: 'say so for both: a new shape otherwise wears the theme fill and outline',
    actual: {
      problems,
      card: body(requests, 'updateShapeProperties', 'slide-s2-a').fields,
      dot: body(requests, 'updateShapeProperties', 'slide-s2-dot').fields,
      elements: compiled!.elements,
    },
    expected: {
      problems: [],
      card: 'shapeBackgroundFill.propertyState,outline.outlineFill.solidFill.color,outline.weight,contentAlignment',
      dot: 'shapeBackgroundFill.solidFill.color,shapeBackgroundFill.solidFill.alpha,outline.propertyState,contentAlignment',
      elements: { a: 'slide-s2-a', b: 'slide-s2-b', dot: 'slide-s2-dot' },
    },
  })

  assert({
    given: 'a line between two cards side by side, written before the second card',
    should: "run from the first card's right side to the second card's left side and stay connected to both",
    actual: {
      from: [transform(connector).translateX! / 12700, transform(connector).translateY! / 12700],
      width: (connector.elementProperties as { size: { width: { magnitude: number } } }).size.width.magnitude / 12700,
      connections: (({ startConnection, endConnection }) => [startConnection, endConnection])(
        body(requests, 'updateLineProperties', 'slide-s2-e2').lineProperties as Record<string, unknown>,
      ),
    },
    expected: {
      from: [130, 315],
      width: 20,
      connections: [
        { connectedObjectId: 'slide-s2-a', connectionSiteIndex: 3 },
        { connectedObjectId: 'slide-s2-b', connectionSiteIndex: 1 },
      ],
    },
  })

  assert({
    given: 'a free line drawn up and to the left, with an arrow, and an image by name',
    should: 'start at its first point flipped both ways, carry the arrow, and use the named URL',
    actual: {
      start: [transform(free).translateX! / 12700, transform(free).translateY! / 12700],
      flips: [transform(free).scaleX, transform(free).scaleY],
      fields: body(requests, 'updateLineProperties', 'slide-s2-e5').fields,
      image: body(requests, 'createImage', 'slide-s2-e6').url,
    },
    expected: {
      start: [400, 200],
      flips: [-1, -1],
      fields: 'lineFill.solidFill.color,weight,endArrow',
      image: 'https://example.com/logo.png',
    },
  })
})

test('compileSlide names what is wrong per element and builds nothing for that slide', () => {
  const { compiled, problems } = compileSlide(
    {
      id: 's3',
      els: [
        { text: 'x', s: 'tittle', at: [0, 0, 10, 10] },
        { text: 'x', at: [0, 0, 10] as unknown as [number, number, number, number] },
        { line: ['ghost', [1, 2]] },
        { box: 'x', fill: 'red', at: [0, 0, 10, 10] },
        { at: [0, 0, 10, 10] },
      ],
    },
    deck,
    0,
  )

  assert({
    given: 'a misspelled style, a short box, a line to a missing shape, a color name, and an element of no kind',
    should: 'report each by its position and compile nothing',
    actual: { compiled, problems },
    expected: {
      compiled: undefined,
      problems: [
        'element 1: unknown style "tittle" (styles: title, accent, card)',
        'element 2: at must be [x, y, width, height] in points',
        'element 3: no shape with id "ghost" on this slide',
        'element 4: fill must be #RRGGBB, got "red"',
        'element 5: needs exactly one of text, box, round, oval, line, image; found none',
      ],
    },
  })
})

const titled = (id: string, extra: Partial<SlideSpec> = {}): SlideSpec => ({
  id,
  els: [{ text: id, s: 'title', at: [0, 0, 100, 40] }],
  ...extra,
})
const places = (slides: Array<{ requests: SlidesRequest[] }>) =>
  slides.map((slide) => (slide.requests[0]!.createSlide as { insertionIndex: number }).insertionIndex)

test('compileDeck appends new slides, replaces known ones in place, and honors after', () => {
  const first = compileDeck({ styles, slides: [titled('s1'), titled('s2'), titled('s3')] }, ['p'])

  assert({
    given: 'three new slides for a deck that holds only its blank slide',
    should: 'place them after it, in the order written',
    actual: { order: first.order, places: places(first.slides), replaced: first.replaced },
    expected: { order: ['p', 'slide-s1', 'slide-s2', 'slide-s3'], places: [1, 2, 3], replaced: [] },
  })

  const fix = compileDeck(
    {
      styles,
      slides: [
        titled('s2'),
        titled('s2b', { after: 's2' }),
        titled('bad', { els: [{ text: 'x', s: 'nope', at: [0, 0, 1, 1] }] }),
      ],
    },
    ['slide-s1', 'slide-s2', 'slide-s3'],
  )

  assert({
    given: 'a fix round: a slide sent again, a new one meant to follow it, and a broken one',
    should: 'replace the first where it sits, insert the second behind it, and report the third with where it belongs',
    actual: { order: fix.order, places: places(fix.slides), replaced: fix.replaced, problems: fix.problems },
    expected: {
      order: ['slide-s1', 'slide-s2', 'slide-s2b', 'slide-s3'],
      places: [1, 2],
      replaced: ['slide-s2'],
      problems: [
        { id: 'bad', after: 's3', problems: ['element 1: unknown style "nope" (styles: title, accent, card)'] },
      ],
    },
  })

  assert({
    given: 'a style with a color name and no slides at all',
    should: 'report both as problems of the whole call',
    actual: compileDeck({ styles: { title: { color: 'white' } }, slides: [] }, []).deckProblems,
    expected: ['style "title": color must be #RRGGBB, got "white"', 'slides must be a non-empty list'],
  })
})

/** A deck API that records each write and refuses any batch that touches a slide named `refused`. */
async function fakeDeck(refused?: string) {
  const writes: string[][] = []
  const secrets = new TestSecretsProvider()
  await saveAccountTokens(secrets, 'jane@example.com', { refreshToken: 'rt', accessToken: 'at', scopes: [] })
  const client = new GoogleClient({
    secrets,
    email: 'jane@example.com',
    client: { clientId: 'id', clientSecret: 'sec' },
    sleep: async () => {},
    fetchFn: (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input))
      if (url.pathname.endsWith(':batchUpdate')) {
        const requests = (JSON.parse(String(init?.body)) as { requests: SlidesRequest[] }).requests
        const at = refused
          ? requests.findIndex((request) => JSON.stringify(request).includes(`slide-${refused}-e1`))
          : -1
        if (at >= 0) {
          return Response.json(
            { error: { code: 400, message: `Invalid requests[${at}].createShape: The size is not valid.` } },
            { status: 400 },
          )
        }
        writes.push(
          requests.map((request) => {
            const [kind, value] = Object.entries(request)[0]!
            return `${kind} ${(value as { objectId: string }).objectId}`
          }),
        )
        return Response.json({ replies: requests.map(() => ({})) })
      }
      // The outline, read for the ids of the speaker-notes boxes.
      return Response.json({
        presentationId: 'deck1',
        slides: ['s1', 's2', 's3'].map((id) => ({
          objectId: `slide-${id}`,
          slideProperties: { notesPage: { notesProperties: { speakerNotesObjectId: `notes-${id}` } } },
        })),
      })
    }) as typeof fetch,
  })
  return { client, writes }
}

test('composeSlides sends a whole deck in one write, then its notes', async () => {
  const { client, writes } = await fakeDeck()
  const result = await composeSlides(
    client,
    'deck1',
    { styles, slides: [titled('s1', { notes: 'Open warmly.' }), titled('s2')] },
    { existing: ['p'], removeAfterwards: ['p'] },
  )

  assert({
    given: 'two described slides for a fresh deck, one with speaker notes',
    should: 'build both in one write that ends by removing the blank slide, then write the notes into their box',
    actual: {
      result,
      writes: writes.map((write) => [write[0], write.at(-1), write.length]),
    },
    expected: {
      result: {
        built: [
          { id: 's1', objectId: 'slide-s1' },
          { id: 's2', objectId: 'slide-s2' },
        ],
        failed: [],
        deckProblems: [],
      },
      writes: [
        ['createSlide slide-s1', 'deleteObject p', 11],
        ['insertText notes-s1', 'insertText notes-s1', 1],
      ],
    },
  })
})

test('composeSlides lands the slides Google accepts and names the element it refused', async () => {
  const { client, writes } = await fakeDeck('s2')
  const result = await composeSlides(
    client,
    'deck1',
    { styles, slides: [titled('s1'), titled('s2'), titled('s3')] },
    { existing: ['slide-s2'] },
  )

  assert({
    given: 'three slides where Google refuses one element of the middle slide, which replaces an existing slide',
    should: 'send each slide alone, keep the two it accepts in order, and say which element of the third was refused',
    actual: {
      built: result.built.map((slide) => slide.id),
      failed: result.failed,
      writes: writes.map((write) => `${write[0]} @${write.length}`),
    },
    expected: {
      built: ['s1', 's3'],
      failed: [
        {
          id: 's2',
          problems: ['Google refused element 1: Invalid requests[2].createShape: The size is not valid.'],
        },
      ],
      writes: ['createSlide slide-s1 @5', 'createSlide slide-s3 @5'],
    },
  })
})

test('composeSlides sends nothing when the call itself is wrong', async () => {
  const { client, writes } = await fakeDeck()
  const result = await composeSlides(
    client,
    'deck1',
    { styles: { title: { color: 'white' } }, slides: [titled('s1')] },
    { existing: [] },
  )

  assert({
    given: 'a style sheet with a color name',
    should: 'report it and write nothing',
    actual: { deckProblems: result.deckProblems, built: result.built, writes },
    expected: { deckProblems: ['style "title": color must be #RRGGBB, got "white"'], built: [], writes: [] },
  })
})
