import type { ReferenceView } from '#lib/made/reference/view.ts'

/** One reference file, as `GET /made/reference-files/_api/list` sends it. */
export type ReferenceItem = ReferenceView

/** Every reference file, on a page of its own inside Sky Made. */
export const REFERENCE_PAGE = '/made/reference-files'

/** What a file is under until it has a subject. */
export const NEW = 'New'

/** One page of a file: a small and a large picture of it, and its width over its height. */
export interface Page {
  small: string
  large: string
  ratio: number
}

const pageAt = (at: string, name: string, ratio: number): Page => ({
  small: `${at}/${name}-small.jpg`,
  large: `${at}/${name}-large.jpg`,
  ratio,
})

export function pagesOf({ pictures }: Pick<ReferenceItem, 'pictures'>): Page[] {
  return pictures?.shapes.map((ratio, index) => pageAt(pictures.at, `${index + 1}`, ratio)) ?? []
}

/** The picture it is known by: a set of loose pictures has one of its own, anything else shows its first page. */
export function coverOf(item: Pick<ReferenceItem, 'pictures'>): Page | null {
  const { pictures } = item
  return pictures?.cover ? pageAt(pictures.at, 'cover', pictures.cover) : (pagesOf(item)[0] ?? null)
}

/** A slide's shape, for a deck whose pictures are on their way: its place is ready before they are. */
const SLIDE = 1.778

/**
 * The shape of its picture. A document shows from its top and a little wider than the page is, so a
 * long word fits under it whole.
 */
export function shapeOf(item: Pick<ReferenceItem, 'pictures' | 'kind'>): number {
  return Math.max(0.85, coverOf(item)?.ratio ?? (item.kind === 'Google Slides' ? SLIDE : 0))
}

/**
 * The files by subject. New ones come first, then the subjects in the order they were first used, so
 * keeping something never moves the rest around. Inside a subject the last one kept comes first.
 */
export function bySubject(items: readonly ReferenceItem[]): { subject: string; items: ReferenceItem[] }[] {
  const groups = new Map<string, ReferenceItem[]>()
  for (const item of items) groups.set(item.subject, [...(groups.get(item.subject) ?? []), item])
  return [...groups]
    .map(([subject, group]) => ({ subject, items: group.toSorted((a, b) => b.kept - a.kept) }))
    .sort((a, b) => (a.subject ? 1 : 0) - (b.subject ? 1 : 0) || a.items.at(-1)!.kept - b.items.at(-1)!.kept)
}

/** Every subject there is, in the order the page shows them. */
export const subjectsOf = (items: readonly ReferenceItem[]): string[] =>
  bySubject(items).flatMap(({ subject }) => subject || [])

/** Its address on the page with all of them. */
export const referenceHref = (id?: string): string =>
  id ? `${REFERENCE_PAGE}?item=${encodeURIComponent(id)}` : REFERENCE_PAGE

/** Its address in the row at the top of Sky Made. */
export const madeReferenceHref = (id: string): string => `/made?ref=${encodeURIComponent(id)}`

/** A file's name may break after an underscore or a dot, so the words in it stay whole. */
export const breakable = (name: string): string => name.replace(/[_.](?=\w)/g, '$&\u200B')

/** A made thing kept here, by its own id or by the address it lives at. */
export function keptFrom(
  items: readonly ReferenceItem[],
  made: { id: string; url: string | null },
): ReferenceItem | undefined {
  return items.find((item) => item.made === made.id || (made.url !== null && item.link === made.url))
}

const short = (title: string) => (title.length > 48 ? `${title.slice(0, 47).trimEnd()}…` : title)

type Named = { title: string }

/** What adding files did: which are new, and which were here already. */
export function addedLine(added: readonly Named[], already: readonly Named[]): string {
  const here = already.length === 1 ? `“${short(already[0]!.title)}” is` : `${already.length} files are`
  if (added.length === 0) return `${here} already in Reference Files`
  const fresh = added.length === 1 ? `Added “${short(added[0]!.title)}”` : `Added ${added.length} files`
  return already.length > 0 ? `${fresh}. ${here} already in Reference Files.` : fresh
}

/** What removing one did: its file went to the Trash, or it is still where it always was. */
export function removedLine(item: Pick<ReferenceItem, 'title' | 'stays' | 'usable'>, trashed: number): string {
  const title = short(item.title)
  if (trashed > 0) return `Moved “${title}” to the Trash`
  return item.stays && item.usable ? `Removed “${title}”. It is still ${item.stays}.` : `Removed “${title}”`
}
