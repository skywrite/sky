import type { Need, Piece } from './types.ts'

/** What a row is about: a message and the ones it repeats, or the thing itself. */
export const piecesOf = (need: Need): Piece[] =>
  (need.type === 'message' ? [need.message, ...(need.repeats ?? [])] : [need]).map(({ id, version }) => ({
    id,
    version,
  }))

/** Whether a row holds nothing beyond what was seen. One copy fewer asks nothing new. */
export const holdsOnly = (need: Need, seen: Piece[]): boolean =>
  piecesOf(need).every(({ id, version }) => seen.some((piece) => piece.id === id && piece.version === version))
