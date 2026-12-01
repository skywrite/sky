/** The parts of proofreading that are plain text work, kept apart from the page so they can be tested without one. */

import type { Piece } from '../find.ts'

/**
 * The text sent for checking: a block as a reader sees it, with the stretches that are not prose filled in — inline
 * code, a link's words. Filling keeps every offset where it was, so a finding maps straight back onto the block.
 * Spelling gets spaces there. Grammar gets a visible filler, so the model reads "run ████ first" as a sentence with
 * something left out and not as one with a word missing.
 */
export function proseOf(text: string, pieces: Piece[], notProse: boolean[], filler = ' '): string {
  let prose = ''
  for (const [index, piece] of pieces.entries()) {
    const part = text.slice(piece.at, piece.at + piece.length)
    prose += notProse[index] ? filler.repeat(part.length) : part
  }
  return prose
}

/** Whether two stretches of one text share any character. */
export function overlaps(a: { start: number; end: number }, b: { start: number; end: number }): boolean {
  return a.start < b.end && b.start < a.end
}

/**
 * Findings without the word still being written: one that ends where typing just left the caret is not a mistake
 * yet. `typingEnd` is that caret, as an offset in the block's visible text, or null when nobody is typing there.
 */
export function withoutWordBeingTyped<T extends { end: number }>(findings: T[], typingEnd: number | null): T[] {
  return typingEnd === null ? findings : findings.filter((finding) => finding.end !== typingEnd)
}

/** Whether a point is on one of the boxes a marked word is drawn in, with a little slack for a finger or a hurried click. */
export function onMark(
  boxes: Iterable<{ left: number; right: number; top: number; bottom: number }>,
  x: number,
  y: number,
  slack = 2,
): boolean {
  for (const box of boxes) {
    if (x >= box.left - slack && x <= box.right + slack && y >= box.top - slack && y <= box.bottom + slack) return true
  }
  return false
}

/** Where a menu of a given size goes for a marked word: under it, above when there is no room, and never off the page. */
export function menuPlace(
  word: { left: number; top: number; bottom: number },
  menu: { width: number; height: number },
  page: { width: number; height: number },
  gap = 6,
  edge = 8,
): { left: number; top: number } {
  const left = Math.max(edge, Math.min(word.left, page.width - menu.width - edge))
  const below = word.bottom + gap
  const fitsBelow = below + menu.height <= page.height - edge
  const above = word.top - gap - menu.height
  return { left, top: fitsBelow || above < edge ? below : above }
}
