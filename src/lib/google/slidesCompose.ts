import type { GoogleClient } from './client.ts'
import { EMU_PER_PT, hexToRgb01 } from './design.ts'
import { batchUpdateSlides, getPresentationOutline } from './slides.ts'

/**
 * A deck described, then built by code.
 *
 * The agent describes each slide as a short list of elements — where each
 * sits, which style it wears, what it says — and this module expands that
 * into the Slides API requests it would otherwise write by hand, four or
 * five per text box. The compiler is pure; `composeSlides` sends its output.
 *
 * Units: points on a 720 x 405 page. Colors: #RRGGBB.
 */

export interface StyleSpec {
  font?: string
  size?: number
  color?: string
  bold?: boolean
  italic?: boolean
  align?: 'left' | 'center' | 'right'
  valign?: 'top' | 'middle' | 'bottom'
  /** Line spacing in percent (100 = the font's own). */
  spacing?: number
  /** Points of space after each paragraph. */
  gap?: number
  bullets?: boolean | 'numbers'
  fill?: string
  fillOpacity?: number
  stroke?: string
  strokeWidth?: number
}

export type Point = [number, number]
export type Box = [number, number, number, number]

/** One element; its kind is the key that names it: text, box, round, oval, line or image. */
export type ElementSpec = StyleSpec & {
  id?: string
  /** A named style from `styles`; the element's own keys override it. */
  s?: string
  at?: Box
  text?: string
  box?: string
  round?: string
  oval?: string
  /** Two ends: a point [x, y] or the id of a shape on the same slide. */
  line?: [Point | string, Point | string]
  /** Elbow line instead of a straight one. */
  bend?: boolean
  arrow?: boolean
  /** An image name from `images`, or a URL. */
  image?: string
}

export interface SlideSpec {
  id: string
  /** An image name from `images`, a URL, or a #RRGGBB color. */
  bg?: string
  notes?: string
  /** Put a NEW slide right after this slide id (default: at the end). */
  after?: string
  els: ElementSpec[]
}

export interface DeckSpec {
  styles?: Record<string, StyleSpec>
  images?: Record<string, string>
  slides: SlideSpec[]
}

export type SlidesRequest = Record<string, unknown>

export interface CompiledSlide {
  id: string
  objectId: string
  requests: SlidesRequest[]
  /** For each request, the part of the description it came from — to explain a refusal from Google. */
  origins: string[]
  notes?: string
  /** Element ids as the agent wrote them → their Google object ids. */
  elements: Record<string, string>
}

export interface CompiledDeck {
  slides: CompiledSlide[]
  /** Slides that could not be compiled, each with what is wrong and the slide it was meant to follow. */
  problems: Array<{ id: string; after?: string; problems: string[] }>
  /** Wrong for the whole call rather than one slide; when set, nothing should be built. */
  deckProblems: string[]
  /** The deck's slide ids as they stand once every compiled slide has landed. */
  order: string[]
  /** Compiled slides that take the place of a slide already in the deck. */
  replaced: string[]
}

const SHAPE_KINDS = { box: 'RECTANGLE', round: 'ROUND_RECTANGLE', oval: 'ELLIPSE' } as const
const KINDS = ['text', 'box', 'round', 'oval', 'line', 'image'] as const
type Kind = (typeof KINDS)[number]
const ID_RE = /^[A-Za-z0-9_-]{1,24}$/
const HEX_RE = /^#[0-9a-fA-F]{6}$/
const ALIGN = { left: 'START', center: 'CENTER', right: 'END' } as const
const VALIGN = { top: 'TOP', middle: 'MIDDLE', bottom: 'BOTTOM' } as const

export function slideObjectId(id: string): string {
  return `slide-${id}`
}

const emu = (pt: number) => Math.round(pt * EMU_PER_PT)

function elementProperties(pageObjectId: string, [x, y, w, h]: Box) {
  return {
    pageObjectId,
    size: { width: { magnitude: emu(w), unit: 'EMU' }, height: { magnitude: emu(h), unit: 'EMU' } },
    transform: { scaleX: 1, scaleY: 1, translateX: emu(x), translateY: emu(y), unit: 'EMU' },
  }
}

interface Span {
  start: number
  end: number
  style: StyleSpec
}

/**
 * Inline marks → plain text plus styled ranges. `[[name|words]]` gives the
 * words the named style's look; `**words**` makes them bold. Positions count
 * UTF-16 units, as the Slides API does.
 */
export function parseMarks(
  source: string,
  styles: Record<string, StyleSpec>,
): { text: string; spans: Span[]; problems: string[] } {
  const spans: Span[] = []
  const problems: string[] = []
  let text = ''
  const mark = /\[\[([A-Za-z0-9_-]+)\|([^\]]*)\]\]|\*\*([^*]+)\*\*/g
  let last = 0
  for (let match = mark.exec(source); match; match = mark.exec(source)) {
    text += source.slice(last, match.index)
    last = match.index + match[0].length
    const words = match[2] ?? match[3] ?? ''
    const start = text.length
    text += words
    if (match[1] !== undefined) {
      const style = styles[match[1]]
      if (!style) problems.push(`unknown style "${match[1]}" in [[${match[1]}|…]]`)
      else if (words) spans.push({ start, end: text.length, style })
    } else if (words) {
      spans.push({ start, end: text.length, style: { bold: true } })
    }
  }
  text += source.slice(last)
  return { text, spans, problems }
}

function textStyle(style: StyleSpec): { style: Record<string, unknown>; fields: string[] } {
  const out: Record<string, unknown> = {}
  const fields: string[] = []
  if (style.font !== undefined) {
    out.fontFamily = style.font
    fields.push('fontFamily')
  }
  if (style.size !== undefined) {
    out.fontSize = { magnitude: style.size, unit: 'PT' }
    fields.push('fontSize')
  }
  if (style.color !== undefined) {
    out.foregroundColor = { opaqueColor: { rgbColor: hexToRgb01(style.color) } }
    fields.push('foregroundColor')
  }
  if (style.bold !== undefined) {
    out.bold = style.bold
    fields.push('bold')
  }
  if (style.italic !== undefined) {
    out.italic = style.italic
    fields.push('italic')
  }
  return { style: out, fields }
}

/** The text of a box, fully styled: base look, paragraphs, bullets, then marked ranges. */
function textRequests(
  objectId: string,
  source: string,
  style: StyleSpec,
  styles: Record<string, StyleSpec>,
  shape: boolean,
) {
  const { text, spans, problems } = parseMarks(source, styles)
  const requests: SlidesRequest[] = []
  if (!text) return { requests, problems }
  requests.push({ insertText: { objectId, insertionIndex: 0, text } })
  const base = textStyle({ bold: false, italic: false, ...style })
  requests.push({
    updateTextStyle: { objectId, textRange: { type: 'ALL' }, style: base.style, fields: base.fields.join(',') },
  })
  const paragraph: Record<string, unknown> = { alignment: ALIGN[style.align ?? (shape ? 'center' : 'left')] }
  const paragraphFields = ['alignment']
  if (style.spacing !== undefined) {
    paragraph.lineSpacing = style.spacing
    paragraphFields.push('lineSpacing')
  }
  if (style.gap !== undefined) {
    paragraph.spaceBelow = { magnitude: style.gap, unit: 'PT' }
    paragraphFields.push('spaceBelow')
  }
  requests.push({
    updateParagraphStyle: {
      objectId,
      textRange: { type: 'ALL' },
      style: paragraph,
      fields: paragraphFields.join(','),
    },
  })
  if (style.bullets) {
    requests.push({
      createParagraphBullets: {
        objectId,
        textRange: { type: 'ALL' },
        bulletPreset: style.bullets === 'numbers' ? 'NUMBERED_DIGIT_ALPHA_ROMAN' : 'BULLET_DISC_CIRCLE_SQUARE',
      },
    })
  }
  for (const span of spans) {
    const ranged = textStyle(span.style)
    if (ranged.fields.length === 0) continue
    requests.push({
      updateTextStyle: {
        objectId,
        textRange: { type: 'FIXED_RANGE', startIndex: span.start, endIndex: span.end },
        style: ranged.style,
        fields: ranged.fields.join(','),
      },
    })
  }
  return { requests, problems }
}

/** Fill, outline and vertical anchoring, always stated: a new shape otherwise wears the theme's defaults. */
function shapeLook(objectId: string, style: StyleSpec, shape: boolean): SlidesRequest[] {
  const properties: Record<string, unknown> = {}
  const fields: string[] = []
  const wantsFill = style.fill !== undefined && style.fill !== 'none'
  if (wantsFill) {
    properties.shapeBackgroundFill = {
      solidFill: { color: { rgbColor: hexToRgb01(style.fill!) }, alpha: style.fillOpacity ?? 1 },
    }
    fields.push('shapeBackgroundFill.solidFill.color', 'shapeBackgroundFill.solidFill.alpha')
  } else if (shape || style.fill === 'none') {
    properties.shapeBackgroundFill = { propertyState: 'NOT_RENDERED' }
    fields.push('shapeBackgroundFill.propertyState')
  }
  const wantsStroke = style.stroke !== undefined && style.stroke !== 'none'
  if (wantsStroke) {
    properties.outline = {
      outlineFill: { solidFill: { color: { rgbColor: hexToRgb01(style.stroke!) } } },
      weight: { magnitude: style.strokeWidth ?? 1, unit: 'PT' },
    }
    fields.push('outline.outlineFill.solidFill.color', 'outline.weight')
  } else if (shape || style.stroke === 'none') {
    properties.outline = { propertyState: 'NOT_RENDERED' }
    fields.push('outline.propertyState')
  }
  const valign = style.valign ?? (shape ? 'middle' : undefined)
  if (valign) {
    properties.contentAlignment = VALIGN[valign]
    fields.push('contentAlignment')
  }
  return fields.length
    ? [{ updateShapeProperties: { objectId, shapeProperties: properties, fields: fields.join(',') } }]
    : []
}

/** Which side of `from` faces `to`, and the point at that side's middle. Sides: 0 top, 1 left, 2 bottom, 3 right. */
function facing(from: Box, to: Box): { site: number; point: Point } {
  const [fx, fy, fw, fh] = from
  const dx = to[0] + to[2] / 2 - (fx + fw / 2)
  const dy = to[1] + to[3] / 2 - (fy + fh / 2)
  if (Math.abs(dx) >= Math.abs(dy)) {
    return dx >= 0 ? { site: 3, point: [fx + fw, fy + fh / 2] } : { site: 1, point: [fx, fy + fh / 2] }
  }
  return dy >= 0 ? { site: 2, point: [fx + fw / 2, fy + fh] } : { site: 0, point: [fx + fw / 2, fy] }
}

function styleProblems(style: StyleSpec, where: string): string[] {
  const problems: string[] = []
  for (const key of ['color', 'fill', 'stroke'] as const) {
    const value = style[key]
    if (value === undefined) continue
    if (key !== 'color' && value === 'none') continue
    if (typeof value !== 'string' || !HEX_RE.test(value))
      problems.push(`${where}: ${key} must be #RRGGBB, got ${JSON.stringify(value)}`)
  }
  for (const key of ['size', 'spacing', 'gap', 'strokeWidth', 'fillOpacity'] as const) {
    const value = style[key]
    if (value !== undefined && (typeof value !== 'number' || !Number.isFinite(value) || value < 0)) {
      problems.push(`${where}: ${key} must be a number, got ${JSON.stringify(value)}`)
    }
  }
  if (style.align !== undefined && !(style.align in ALIGN))
    problems.push(`${where}: align must be left, center or right`)
  if (style.valign !== undefined && !(style.valign in VALIGN))
    problems.push(`${where}: valign must be top, middle or bottom`)
  return problems
}

function boxProblem(at: unknown, where: string): string | null {
  if (!Array.isArray(at) || at.length !== 4 || at.some((n) => typeof n !== 'number' || !Number.isFinite(n))) {
    return `${where}: at must be [x, y, width, height] in points`
  }
  if (at[2] <= 0 || at[3] <= 0) return `${where}: width and height must be above zero`
  return null
}

/** One slide's requests, or what is wrong with its description. */
export function compileSlide(
  slide: SlideSpec,
  deck: { styles: Record<string, StyleSpec>; images: Record<string, string> },
  insertionIndex: number,
): { compiled?: CompiledSlide; problems: string[] } {
  const problems: string[] = []
  if (typeof slide.id !== 'string' || !ID_RE.test(slide.id)) {
    return { problems: [`slide id must be 1-24 letters, digits, - or _; got ${JSON.stringify(slide.id)}`] }
  }
  const pageObjectId = slideObjectId(slide.id)
  const requests: SlidesRequest[] = []
  const origins: string[] = []
  const add = (origin: string, ...more: SlidesRequest[]) => {
    for (const request of more) {
      requests.push(request)
      origins.push(origin)
    }
  }
  add('the slide itself', {
    createSlide: { objectId: pageObjectId, insertionIndex, slideLayoutReference: { predefinedLayout: 'BLANK' } },
  })
  if (slide.bg !== undefined) {
    const image = deck.images[slide.bg] ?? (/^https?:\/\//.test(slide.bg) ? slide.bg : undefined)
    if (HEX_RE.test(slide.bg)) {
      add('bg', {
        updatePageProperties: {
          objectId: pageObjectId,
          pageProperties: { pageBackgroundFill: { solidFill: { color: { rgbColor: hexToRgb01(slide.bg) } } } },
          fields: 'pageBackgroundFill.solidFill.color',
        },
      })
    } else if (image) {
      add('bg', {
        updatePageProperties: {
          objectId: pageObjectId,
          pageProperties: { pageBackgroundFill: { stretchedPictureFill: { contentUrl: image } } },
          fields: 'pageBackgroundFill',
        },
      })
    } else {
      problems.push(`bg "${slide.bg}" is neither a #RRGGBB color, a name in images, nor a URL`)
    }
  }
  if (!Array.isArray(slide.els)) return { problems: [...problems, 'els must be a list of elements'] }

  // First pass: where every named shape sits, so lines can attach to shapes written after them.
  const boxes = new Map<string, { at: Box; kind: Kind }>()
  const elements: Record<string, string> = {}
  const seen = new Set<string>()
  slide.els.forEach((el, index) => {
    const kind = KINDS.find((k) => el[k] !== undefined)
    const id = el.id
    if (id === undefined) return
    if (typeof id !== 'string' || !ID_RE.test(id))
      problems.push(`element ${index + 1}: id must be 1-24 letters, digits, - or _`)
    else if (seen.has(id)) problems.push(`element ${index + 1}: id "${id}" is used twice on this slide`)
    else {
      seen.add(id)
      if (kind && kind !== 'line' && Array.isArray(el.at) && el.at.length === 4) boxes.set(id, { at: el.at, kind })
    }
  })

  slide.els.forEach((el, index) => {
    const where = `element ${index + 1}${el.id ? ` (${el.id})` : ''}`
    const kinds = KINDS.filter((k) => el[k] !== undefined)
    if (kinds.length !== 1) {
      problems.push(`${where}: needs exactly one of ${KINDS.join(', ')}; found ${kinds.join(', ') || 'none'}`)
      return
    }
    const kind = kinds[0]!
    if (el.s !== undefined && !deck.styles[el.s]) {
      problems.push(
        `${where}: unknown style "${el.s}" (styles: ${Object.keys(deck.styles).join(', ') || 'none defined'})`,
      )
      return
    }
    const style: StyleSpec = { ...(el.s ? deck.styles[el.s] : {}), ...el }
    const before = problems.length
    problems.push(...styleProblems(style, where))
    const objectId = `${pageObjectId}-${el.id ?? `e${index + 1}`}`
    if (el.id) elements[el.id] = objectId

    if (kind === 'line') {
      const ends = el.line
      if (!Array.isArray(ends) || ends.length !== 2) {
        problems.push(`${where}: line must be [from, to], each a point [x, y] or a shape id`)
        return
      }
      const isPoint = (end: unknown): end is Point =>
        Array.isArray(end) && end.length === 2 && end.every((n) => typeof n === 'number' && Number.isFinite(n))
      const resolved = ends.map((end, i) => {
        if (isPoint(end)) return { point: end, connection: undefined }
        if (typeof end !== 'string') {
          problems.push(`${where}: a line end must be a point [x, y] or a shape id`)
          return undefined
        }
        const shape = boxes.get(end)
        if (!shape) {
          problems.push(`${where}: no shape with id "${end}" on this slide`)
          return undefined
        }
        const other = ends[1 - i]
        const toward: Box | undefined = isPoint(other)
          ? [other[0], other[1], 0, 0]
          : typeof other === 'string'
            ? boxes.get(other)?.at
            : undefined
        // The other end reports its own problem; this one just has nothing to face.
        if (!toward) return undefined
        const { site, point } = facing(shape.at, toward)
        // Rectangles keep a real connection, so the line follows when a person moves the box.
        const connects = shape.kind === 'box' || shape.kind === 'round'
        return {
          point,
          connection: connects ? { connectedObjectId: `${pageObjectId}-${end}`, connectionSiteIndex: site } : undefined,
        }
      })
      if (problems.length > before || !resolved[0] || !resolved[1]) return
      const [a, b] = [resolved[0].point, resolved[1].point]
      const dx = b[0] - a[0]
      const dy = b[1] - a[1]
      add(where, {
        createLine: {
          objectId,
          lineCategory: el.bend ? 'BENT' : 'STRAIGHT',
          elementProperties: {
            pageObjectId,
            size: {
              width: { magnitude: emu(Math.abs(dx)), unit: 'EMU' },
              height: { magnitude: emu(Math.abs(dy)), unit: 'EMU' },
            },
            transform: {
              scaleX: dx < 0 ? -1 : 1,
              scaleY: dy < 0 ? -1 : 1,
              translateX: emu(a[0]),
              translateY: emu(a[1]),
              unit: 'EMU',
            },
          },
        },
      })
      const lineProperties: Record<string, unknown> = {
        lineFill: {
          solidFill: {
            color: { rgbColor: hexToRgb01(style.stroke && style.stroke !== 'none' ? style.stroke : '#808080') },
          },
        },
        weight: { magnitude: style.strokeWidth ?? 1, unit: 'PT' },
      }
      const fields = ['lineFill.solidFill.color', 'weight']
      if (el.arrow) {
        lineProperties.endArrow = 'OPEN_ARROW'
        fields.push('endArrow')
      }
      if (resolved[0].connection) {
        lineProperties.startConnection = resolved[0].connection
        fields.push('startConnection')
      }
      if (resolved[1].connection) {
        lineProperties.endConnection = resolved[1].connection
        fields.push('endConnection')
      }
      add(where, { updateLineProperties: { objectId, lineProperties, fields: fields.join(',') } })
      return
    }

    const atProblem = boxProblem(el.at, where)
    if (atProblem) {
      problems.push(atProblem)
      return
    }
    if (kind === 'image') {
      const url = deck.images[el.image!] ?? (/^https?:\/\//.test(el.image!) ? el.image : undefined)
      if (!url) {
        problems.push(`${where}: image "${el.image}" is neither a name in images nor a URL`)
        return
      }
      if (problems.length > before) return
      add(where, { createImage: { objectId, url, elementProperties: elementProperties(pageObjectId, el.at!) } })
      return
    }
    const shape = kind !== 'text'
    const words = el[kind]
    if (typeof words !== 'string') {
      problems.push(`${where}: ${kind} takes its words as a string ("" for none)`)
      return
    }
    // A reported look (a color name, say) must not reach the requests: the converter throws on it.
    if (problems.length > before) return
    const worded = textRequests(objectId, words, style, deck.styles, shape)
    problems.push(...worded.problems.map((problem) => `${where}: ${problem}`))
    if (problems.length > before) return
    add(
      where,
      {
        createShape: {
          objectId,
          shapeType: shape ? SHAPE_KINDS[kind as keyof typeof SHAPE_KINDS] : 'TEXT_BOX',
          elementProperties: elementProperties(pageObjectId, el.at!),
        },
      },
      ...shapeLook(objectId, style, shape),
      ...worded.requests,
    )
  })

  if (problems.length) return { problems }
  return {
    compiled: {
      id: slide.id,
      objectId: pageObjectId,
      requests,
      origins,
      notes: slide.notes?.trim() || undefined,
      elements,
    },
    problems,
  }
}

/**
 * The whole call: every slide compiled, each placed against the deck as it
 * stands. A slide whose id is already in the deck replaces that slide where
 * it sits; a new one goes after `after`, else at the end. `existing` is the
 * deck's slide object ids in order.
 */
export function compileDeck(spec: DeckSpec, existing: readonly string[]): CompiledDeck {
  const styles = spec.styles ?? {}
  const images = spec.images ?? {}
  const order = [...existing]
  const slides: CompiledSlide[] = []
  const problems: CompiledDeck['problems'] = []
  const replaced: string[] = []
  const ids = new Set<string>()
  // Wrong for the whole call, not for one slide: nothing should be built on a broken style sheet.
  const deckProblems: string[] = []
  for (const [name, style] of Object.entries(styles)) deckProblems.push(...styleProblems(style, `style "${name}"`))
  for (const [name, url] of Object.entries(images)) {
    if (typeof url !== 'string' || !/^https?:\/\//.test(url)) deckProblems.push(`image "${name}" must be a URL`)
  }
  if (!Array.isArray(spec.slides) || spec.slides.length === 0) deckProblems.push('slides must be a non-empty list')
  if (deckProblems.length) return { slides, problems, deckProblems, order, replaced }

  for (const slide of Array.isArray(spec.slides) ? spec.slides : []) {
    const id = typeof slide?.id === 'string' ? slide.id : '?'
    const objectId = slideObjectId(id)
    const found: string[] = []
    if (ids.has(id)) found.push(`slide id "${id}" appears twice in this call`)
    ids.add(id)
    let index = order.indexOf(objectId)
    const replaces = index >= 0
    if (!replaces) {
      index = order.length
      if (slide.after !== undefined) {
        const anchor = order.indexOf(slideObjectId(slide.after))
        if (anchor < 0) found.push(`after "${slide.after}": no such slide in the deck`)
        else index = anchor + 1
      }
    }
    const { compiled, problems: own } = compileSlide(slide, { styles, images }, index)
    found.push(...own)
    if (found.length || !compiled) {
      problems.push({ id, after: order[index - 1]?.replace(/^slide-/, ''), problems: found })
      continue
    }
    if (replaces) replaced.push(objectId)
    else order.splice(index, 0, objectId)
    slides.push(compiled)
  }
  return { slides, problems, order, replaced, deckProblems }
}

export interface ComposedSlides {
  built: Array<{ id: string; objectId: string }>
  /** Slides not built, with why and where they were meant to go. */
  failed: Array<{ id: string; after?: string; problems: string[] }>
  /** Problems with the call as a whole; when set, nothing was sent. */
  deckProblems: string[]
}

/** Which element Google objected to, read from the request index in its message. */
function refusal(err: unknown, slide: CompiledSlide, offset: number): string {
  const message = (err instanceof Error ? err.message : String(err)).replace(/^Google API \d+ on \S+: /, '')
  const index = /requests\[(\d+)\]/.exec(message)
  const origin = index ? slide.origins[Number(index[1]) - offset] : undefined
  return origin ? `Google refused ${origin}: ${message}` : `Google refused this slide: ${message}`
}

/**
 * Put a described deck into a real presentation and add its speaker notes.
 * One request carries the whole call when Google accepts it. When it
 * refuses, nothing has landed (a batch is all or nothing), so each slide is
 * sent alone: the good ones land and each refused one names the element
 * Google objected to.
 *
 * `existing` is the deck's slide ids in order. `removeAfterwards` are slides
 * to delete once the new ones exist — the blank slide of a fresh deck.
 */
export async function composeSlides(
  client: GoogleClient,
  presentationId: string,
  spec: DeckSpec,
  options: { existing: readonly string[]; removeAfterwards?: readonly string[] },
): Promise<ComposedSlides> {
  const compiled = compileDeck(spec, options.existing)
  const result: ComposedSlides = { built: [], failed: [...compiled.problems], deckProblems: compiled.deckProblems }
  if (compiled.deckProblems.length || compiled.slides.length === 0) return result

  const replaced = new Set(compiled.replaced)
  // A replaced slide is deleted right before its new version takes the same id and place.
  const removal = (slide: CompiledSlide): SlidesRequest[] =>
    replaced.has(slide.objectId) ? [{ deleteObject: { objectId: slide.objectId } }] : []
  const cleanup = (options.removeAfterwards ?? []).map((objectId) => ({ deleteObject: { objectId } }))

  try {
    await batchUpdateSlides(client, presentationId, [
      ...compiled.slides.flatMap((slide) => [...removal(slide), ...slide.requests]),
      ...cleanup,
    ])
    result.built = compiled.slides.map(({ id, objectId }) => ({ id, objectId }))
  } catch {
    // Every new slide that fails shifts the ones after it up by one place.
    let missing = 0
    for (const slide of compiled.slides) {
      const before = removal(slide)
      const create = slide.requests[0]!.createSlide as { insertionIndex: number }
      const placed = { createSlide: { ...create, insertionIndex: create.insertionIndex - missing } }
      try {
        await batchUpdateSlides(client, presentationId, [...before, placed, ...slide.requests.slice(1)])
        result.built.push({ id: slide.id, objectId: slide.objectId })
      } catch (err) {
        if (!replaced.has(slide.objectId)) missing++
        result.failed.push({ id: slide.id, problems: [refusal(err, slide, before.length)] })
      }
    }
    if (cleanup.length && result.built.length) await batchUpdateSlides(client, presentationId, cleanup)
  }

  const built = new Set(result.built.map((slide) => slide.objectId))
  const noted = compiled.slides.filter((slide) => slide.notes && built.has(slide.objectId))
  if (noted.length) {
    // A slide's notes box only has an id once the slide exists.
    const outline = await getPresentationOutline(client, presentationId)
    const notesIds = new Map(outline.slides.map((slide) => [slide.objectId, slide.notesObjectId]))
    const requests = noted.flatMap((slide) => {
      const objectId = notesIds.get(slide.objectId)
      return objectId ? [{ insertText: { objectId, insertionIndex: 0, text: slide.notes! } }] : []
    })
    if (requests.length) await batchUpdateSlides(client, presentationId, requests)
  }
  return result
}
