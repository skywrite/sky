import { z } from 'zod'

/**
 * Non-destructive per-slide edits stored alongside a Sky Slides deck record.
 *
 * Pure browser-safe module (no `node:*` imports) so both the host server and the sandboxed
 * iframe runtime share one canonical validation and ordering algorithm.
 */
export const DeckEdits = z.strictObject({
  /** Permutation of 0-based source slide indices (from the deck's JSX order). */
  order: z.array(z.number().int().min(0).max(200)).max(200).optional(),
  /** Set of 0-based source slide indices hidden from Stage, Presenter Console, and PDF export. */
  hidden: z.array(z.number().int().min(0).max(200)).max(200).optional(),
  /** Edited speaker notes keyed by String(sourceIndex); overrides the slide's JSX `notes`. */
  notes: z.record(z.string().regex(/^\d+$/), z.array(z.string().trim().max(1000)).max(20)).optional(),
})
export type DeckEdits = z.infer<typeof DeckEdits>

export type EditedSlide<T> = T & {
  /** Original 0-based slide index in the deck's TSX source. */
  sourceIndex: number
  /** True when the owner hid this slide from Stage, Presenter Console, and PDF export. */
  hidden: boolean
}

export function normalizeDeckEdits(edits: DeckEdits | null | undefined): DeckEdits | undefined {
  if (!edits) return undefined
  const order = edits.order?.length ? [...new Set(edits.order)] : undefined
  const hidden = edits.hidden?.length ? [...new Set(edits.hidden)].sort((a, b) => a - b) : undefined
  const notesEntries = edits.notes
    ? Object.entries(edits.notes).map(([k, list]) => [k, list.map((s) => s.trim()).filter(Boolean)] as const)
    : []
  const notes = notesEntries.length ? Object.fromEntries(notesEntries) : undefined
  if (!order && !hidden && !notes) return undefined
  return {
    ...(order && { order }),
    ...(hidden && { hidden }),
    ...(notes && { notes }),
  }
}

export function applyDeckEdits<T extends { notesList: string[] }>(
  rawSlides: readonly T[],
  edits?: DeckEdits | null,
  options?: { includeHidden?: boolean },
): EditedSlide<T>[] {
  const count = rawSlides.length
  if (count === 0) return []

  const seen = new Set<number>()
  const orderedIndices: number[] = []
  for (const idx of edits?.order ?? []) {
    if (Number.isInteger(idx) && idx >= 0 && idx < count && !seen.has(idx)) {
      seen.add(idx)
      orderedIndices.push(idx)
    }
  }
  for (let i = 0; i < count; i++) {
    if (!seen.has(i)) orderedIndices.push(i)
  }

  const hiddenSet = new Set((edits?.hidden ?? []).filter((idx) => Number.isInteger(idx) && idx >= 0 && idx < count))

  const mapped: EditedSlide<T>[] = orderedIndices.map((sourceIndex) => {
    const slide = rawSlides[sourceIndex]!
    const overrideNotes =
      edits?.notes && Object.hasOwn(edits.notes, String(sourceIndex)) ? edits.notes[String(sourceIndex)]! : undefined
    return {
      ...slide,
      ...(overrideNotes !== undefined && { notesList: overrideNotes }),
      sourceIndex,
      hidden: hiddenSet.has(sourceIndex),
    }
  })

  if (options?.includeHidden === false) {
    const visible = mapped.filter((slide) => !slide.hidden)
    // Never leave Stage or PDF export completely blank if every slide was hidden.
    return visible.length > 0 ? visible : mapped
  }
  return mapped
}

/** Move a slide from `fromPos` to `toPos` in the displayed slide order and return updated `DeckEdits`. */
export function moveSlideInEdits(
  currentEdits: DeckEdits | undefined,
  currentOrder: readonly number[],
  fromPos: number,
  toPos: number,
): DeckEdits | undefined {
  if (fromPos === toPos || fromPos < 0 || toPos < 0 || fromPos >= currentOrder.length || toPos >= currentOrder.length) {
    return currentEdits
  }
  const nextOrder = [...currentOrder]
  const [moved] = nextOrder.splice(fromPos, 1)
  if (moved === undefined) return currentEdits
  nextOrder.splice(toPos, 0, moved)
  const isIdentity = nextOrder.every((val, idx) => val === idx)
  const { order: _prevOrder, ...rest } = currentEdits ?? {}
  return normalizeDeckEdits({
    ...rest,
    ...(isIdentity ? {} : { order: nextOrder }),
  })
}

/** Toggle hidden state for `sourceIndex` and return updated `DeckEdits`. */
export function toggleSlideHiddenInEdits(
  currentEdits: DeckEdits | undefined,
  sourceIndex: number,
): DeckEdits | undefined {
  const hiddenSet = new Set(currentEdits?.hidden ?? [])
  if (hiddenSet.has(sourceIndex)) hiddenSet.delete(sourceIndex)
  else hiddenSet.add(sourceIndex)
  const { hidden: _prevHidden, ...rest } = currentEdits ?? {}
  return normalizeDeckEdits({
    ...rest,
    ...(hiddenSet.size > 0 ? { hidden: [...hiddenSet].sort((a, b) => a - b) } : {}),
  })
}

/** Set speaker notes for `sourceIndex` (splitting lines into trimmed non-empty paragraphs). */
export function setSlideNotesInEdits(
  currentEdits: DeckEdits | undefined,
  sourceIndex: number,
  notes: readonly string[],
): DeckEdits | undefined {
  const cleaned = notes.map((line) => line.trim()).filter(Boolean)
  const nextNotes = { ...currentEdits?.notes, [String(sourceIndex)]: cleaned }
  return normalizeDeckEdits({
    ...currentEdits,
    notes: nextNotes,
  })
}
