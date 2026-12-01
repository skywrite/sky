/**
 * Sky's own marks under misspelled words and grammar slips, painted with the CSS Custom Highlight API: nothing is
 * added to the page, so the editor's DOM, its undo history and the reader's selection stay as they are. Every editor
 * on the page shares the one highlight of each kind, adding and removing its own ranges.
 */

export type MarkKind = 'spelling' | 'grammar'

const NAMES: Record<MarkKind, string> = { spelling: 'sky-spelling', grammar: 'sky-grammar' }

const highlights: Partial<Record<MarkKind, Highlight>> = {}

/** False in a browser without highlights; there the browser's own spell check stays in charge. */
export function marksSupported(): boolean {
  return typeof CSS !== 'undefined' && 'highlights' in CSS && typeof Highlight !== 'undefined'
}

export function mark(kind: MarkKind, range: Range) {
  let highlight = highlights[kind]
  if (!highlight) {
    highlight = new Highlight()
    highlights[kind] = highlight
    CSS.highlights.set(NAMES[kind], highlight)
  }
  highlight.add(range)
}

export function unmark(kind: MarkKind, range: Range) {
  highlights[kind]?.delete(range)
}
