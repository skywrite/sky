/**
 * Progressive tag and relationship enrichment state for a live chat session.
 *
 * During a chat, a lighter model can add tags and rel links after each turn
 * while the person edits them freely in the Details rail. At Save & close,
 * the reasoning model runs a final pass over the full conversation and
 * reconciles untouched live picks — with two strict invariants:
 *   1. Anything the person manually added stays.
 *   2. Anything the person manually removed never comes back.
 *
 * Pure data and derivations; no I/O or model calls live here.
 */

export interface ChatEnrichmentState {
  /** Current tags shown on the conversation. */
  tags: string[]
  /** Current rel entries shown on the conversation. */
  rel: string[]
  /** Tags already present on a resumed transcript (preserved unless removed). */
  savedTags: string[]
  /** Rel entries already present on a resumed transcript (preserved unless removed). */
  savedRel: string[]
  /** Tags manually added by the user during this session (always kept). */
  manualTags: string[]
  /** Tags explicitly removed by the user (never re-added by auto-enrichment). */
  removedTags: string[]
  /** Rel entries manually added by the user during this session (always kept). */
  manualRel: string[]
  /** Rel entries explicitly removed by the user (never re-added by auto-enrichment). */
  removedRel: string[]
  /** Own completed exchange count last enriched in the background. */
  enrichedTurn: number
  /** Whether the user edited tags or rel in this session. */
  dirty?: boolean
}

export function tagKey(value: string): string {
  return value.trim().toLowerCase()
}

function normalizeEntityName(value: string): string {
  return value
    .toLowerCase()
    .replace(/[\s\-_]+/g, ' ')
    .trim()
}

export function relKey(value: string): string {
  const trimmed = value.trim()
  if (/^https?:\/\//i.test(trimmed) || /\]\(https?:\/\//i.test(trimmed)) return trimmed.toLowerCase()
  return normalizeEntityName(trimmed.replace(/\.md$/i, ''))
}

function dedupe(values: readonly string[], keyOf: (v: string) => string): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const raw of values) {
    const trimmed = raw.trim()
    if (!trimmed) continue
    const key = keyOf(trimmed)
    if (!key || seen.has(key)) continue
    seen.add(key)
    out.push(trimmed)
  }
  return out
}

function readStringList(value: unknown, keyOf: (v: string) => string): string[] {
  if (!Array.isArray(value)) return []
  return dedupe(
    value.filter((entry): entry is string => typeof entry === 'string'),
    keyOf,
  )
}

export function createEnrichmentState(seed?: {
  tags?: readonly string[]
  rel?: readonly string[]
}): ChatEnrichmentState {
  const tags = dedupe(seed?.tags ?? [], tagKey)
  const rel = dedupe(seed?.rel ?? [], relKey)
  return {
    tags,
    rel,
    savedTags: [...tags],
    savedRel: [...rel],
    manualTags: [],
    removedTags: [],
    manualRel: [],
    removedRel: [],
    enrichedTurn: 0,
  }
}

export function readChatEnrichment(value: unknown): ChatEnrichmentState | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
  const raw = value as Record<string, unknown>
  const enrichedTurn =
    typeof raw.enrichedTurn === 'number' && Number.isSafeInteger(raw.enrichedTurn) && raw.enrichedTurn >= 0
      ? raw.enrichedTurn
      : 0
  return {
    tags: readStringList(raw.tags, tagKey),
    rel: readStringList(raw.rel, relKey),
    savedTags: readStringList(raw.savedTags, tagKey),
    savedRel: readStringList(raw.savedRel, relKey),
    manualTags: readStringList(raw.manualTags, tagKey),
    removedTags: readStringList(raw.removedTags, tagKey),
    manualRel: readStringList(raw.manualRel, relKey),
    removedRel: readStringList(raw.removedRel, relKey),
    enrichedTurn,
    ...(raw.dirty === true ? { dirty: true } : {}),
  }
}

/**
 * Apply a full tag list edited by the user in the Details rail.
 * Newly present tags become manual additions; dropped tags become explicit removals.
 */
export function applyManualTags(state: ChatEnrichmentState, nextRaw: readonly string[]): ChatEnrichmentState {
  const next = dedupe(nextRaw, tagKey)
  const prevKeys = new Set(state.tags.map(tagKey))
  const nextKeys = new Set(next.map(tagKey))
  const manual = new Map(state.manualTags.map((t) => [tagKey(t), t]))
  const removed = new Map(state.removedTags.map((t) => [tagKey(t), t]))
  const saved = state.savedTags.filter((t) => nextKeys.has(tagKey(t)))

  for (const tag of next) {
    const key = tagKey(tag)
    removed.delete(key)
    if (!prevKeys.has(key)) manual.set(key, tag)
  }
  for (const tag of state.tags) {
    const key = tagKey(tag)
    if (!nextKeys.has(key)) {
      manual.delete(key)
      removed.set(key, tag)
    }
  }
  return {
    ...state,
    tags: next,
    savedTags: saved,
    manualTags: [...manual.values()],
    removedTags: [...removed.values()],
    dirty: true,
  }
}

/**
 * Apply a full rel list edited by the user in the Details rail.
 * Newly present links become manual additions; dropped links become explicit removals.
 */
export function applyManualRel(state: ChatEnrichmentState, nextRaw: readonly string[]): ChatEnrichmentState {
  const next = dedupe(nextRaw, relKey)
  const prevKeys = new Set(state.rel.map(relKey))
  const nextKeys = new Set(next.map(relKey))
  const manual = new Map(state.manualRel.map((r) => [relKey(r), r]))
  const removed = new Map(state.removedRel.map((r) => [relKey(r), r]))
  const saved = state.savedRel.filter((r) => nextKeys.has(relKey(r)))

  for (const ref of next) {
    const key = relKey(ref)
    removed.delete(key)
    if (!prevKeys.has(key)) manual.set(key, ref)
  }
  for (const ref of state.rel) {
    const key = relKey(ref)
    if (!nextKeys.has(key)) {
      manual.delete(key)
      removed.set(key, ref)
    }
  }
  return {
    ...state,
    rel: next,
    savedRel: saved,
    manualRel: [...manual.values()],
    removedRel: [...removed.values()],
    dirty: true,
  }
}

function relBucket(ref: string): number {
  const trimmed = ref.trim()
  if (/^https?:\/\//i.test(trimmed) || /\]\(https?:\/\//i.test(trimmed)) return 2
  if (/^\d{4}-\d{2}-\d{2}\//.test(trimmed) || trimmed.startsWith('time/')) return 1
  if (/^(?:projects|orgs|people|people-old|places|groups|decisions|goals)\//i.test(trimmed)) return 0
  if (!trimmed.includes('/')) return 0
  return 1
}

/** Order primary entities (projects, orgs, people, places) ahead of dated records and URLs while preserving order within each group. */
export function sortRelEntitiesFirst(values: readonly string[]): string[] {
  return [...values].sort((a, b) => relBucket(a) - relBucket(b))
}

/**
 * Additively merge live progressive enrichment suggestions and deterministic factual
 * links into the session state. Never drops existing tags/rel and never re-adds items
 * the user explicitly removed.
 */
export function mergeLiveEnrichment(
  state: ChatEnrichmentState,
  update: {
    tags?: readonly string[]
    rel?: readonly string[]
    factualRel?: readonly string[]
    turn?: number
  },
): ChatEnrichmentState {
  const removedTagKeys = new Set(state.removedTags.map(tagKey))
  const removedRelKeys = new Set(state.removedRel.map(relKey))

  const nextTags = dedupe([...state.tags, ...(update.tags ?? []).filter((t) => !removedTagKeys.has(tagKey(t)))], tagKey)
  const nextRel = sortRelEntitiesFirst(
    dedupe(
      [
        ...state.rel,
        ...(update.factualRel ?? []).filter((r) => !removedRelKeys.has(relKey(r))),
        ...(update.rel ?? []).filter((r) => !removedRelKeys.has(relKey(r))),
      ],
      relKey,
    ),
  )
  return {
    ...state,
    tags: nextTags,
    rel: nextRel,
    enrichedTurn: update.turn !== undefined ? Math.max(state.enrichedTurn, update.turn) : state.enrichedTurn,
  }
}

/**
 * Reconcile tags and rel at Save & close using the reasoning final pass.
 *
 * When the final pass answers (even with an empty list), untouched live auto-picks
 * are reconciled against its result while:
 *   - every tag/link the user manually added stays
 *   - every tag/link already saved on a resumed transcript stays unless removed
 *   - every factual link (read/created/external/about) stays unless removed
 *   - every tag/link the user explicitly removed stays removed
 *
 * When the final pass abstains or was not requested (`undefined`), existing live
 * picks are preserved so transient failures never lose work.
 */
export function reconcileFinalEnrichment(
  state: ChatEnrichmentState,
  final: {
    /** Reasoning final-pass tags, or undefined if the pass did not run / abstained */
    tags?: readonly string[]
    /** Reasoning final-pass entity + document rels, or undefined if the pass did not run / abstained */
    rel?: readonly string[]
    /** Deterministic factual links from the session (read_file, created docs, external files, aboutRefs) */
    factualRel?: readonly string[]
  },
): { tags: string[]; rel: string[] } {
  const removedTagKeys = new Set(state.removedTags.map(tagKey))
  const removedRelKeys = new Set(state.removedRel.map(relKey))

  const rawTags =
    final.tags !== undefined
      ? [...state.savedTags, ...state.manualTags, ...final.tags]
      : [...state.tags, ...state.manualTags]
  const tags = dedupe(
    rawTags.filter((t) => !removedTagKeys.has(tagKey(t))),
    tagKey,
  )

  const factual = final.factualRel ?? []
  const rawRel =
    final.rel !== undefined
      ? [...state.savedRel, ...state.manualRel, ...final.rel, ...factual]
      : [...state.rel, ...state.manualRel, ...factual]
  const rel = sortRelEntitiesFirst(
    dedupe(
      rawRel.filter((r) => !removedRelKeys.has(relKey(r))),
      relKey,
    ),
  )

  return { tags, rel }
}
