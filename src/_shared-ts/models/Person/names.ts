import latinize from '#lib/string/latinize.ts'
import { normalizeName } from '#shared/models/Store/normalize.ts'

/** Honorific titles that mark a titled form rather than a legal name. */
const TITLE_PREFIX = /^(?:dr|mr|mrs|ms)(?:\.|\s)/i
/** A single letter with an optional period (e.g. "B" or "B."). */
const SINGLE_INITIAL = /^\p{L}\.?$/u

export interface PersonNames {
  preferred: string
  legal?: string
  others: string[]
}

export interface FormalFirstNameWarning {
  current: string
  suggested: string
}

function cleanSpaces(value: string): string {
  return value.normalize('NFC').trim().replace(/\s+/g, ' ')
}

function nameWords(value: string): string[] {
  return cleanSpaces(value)
    .split(' ')
    .filter((word) => /[\p{L}\p{N}]/u.test(word))
}

/**
 * Fold a name for spelling comparison: strip accents, lowercase, and ignore
 * punctuation and spacing (so "José Ruiz" and "Jose Ruiz" compare equal).
 */
export function foldedName(value: string): string {
  return latinize(value)
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, '')
}

/**
 * Whether a candidate in slot 1 counts as a person's separate legal name,
 * given their preferred name in slot 0.
 *
 * The name list is positional (`[preferred, legal, ...others]`), and many
 * people have no separate legal name, so slot 1 is often a nickname or
 * alternate spelling. Count it as legal only when it:
 * - has two or more words
 * - is not the preferred name spelled differently (ignoring accents, case, punctuation)
 * - is at least as long as the preferred name
 * - has no title (Dr, Mr, Mrs, Ms)
 * - does not end in a single initial ("Matt B")
 */
export function isLegalName(candidate: string, preferred: string): boolean {
  const legal = cleanSpaces(candidate)
  const pref = cleanSpaces(preferred)
  if (!legal || !pref) return false

  const words = nameWords(legal)
  if (words.length < 2) return false
  if (foldedName(legal) === foldedName(pref)) return false
  if (legal.length < pref.length) return false
  if (TITLE_PREFIX.test(legal)) return false
  if (SINGLE_INITIAL.test(words[words.length - 1]!)) return false

  return true
}

function dedupeNames(names: readonly string[]): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const raw of names) {
    const cleaned = cleanSpaces(raw)
    if (!cleaned) continue
    const key = normalizeName(cleaned)
    if (seen.has(key)) continue
    seen.add(key)
    out.push(cleaned)
  }
  return out
}

/**
 * Split a person's ordered `name:` list into preferred name, optional legal
 * name (slot 1 when it satisfies `isLegalName`), and everything else.
 */
export function splitPersonNames(names: readonly string[]): PersonNames {
  const unique = dedupeNames(names)
  if (unique.length === 0) return { preferred: '', others: [] }
  const [preferred, second, ...rest] = unique
  if (second && isLegalName(second, preferred!)) {
    return { preferred: preferred!, legal: second, others: rest }
  }
  return { preferred: preferred!, others: second ? [second, ...rest] : rest }
}

/**
 * Assemble a person's `name:` list in `[preferred, legal, ...others]` order,
 * trimming blanks and deduplicating while keeping distinct accent spellings.
 */
export function joinPersonNames(parts: { preferred: string; legal?: string; others?: readonly string[] }): string[] {
  const items: string[] = []
  if (parts.preferred.trim()) items.push(parts.preferred)
  if (parts.legal?.trim()) items.push(parts.legal)
  if (parts.others) items.push(...parts.others)
  return dedupeNames(items)
}

/**
 * Promote another name (from `others`, `legal`, or a new name) to preferred
 * while keeping an existing legal name in the legal slot.
 *
 * When there is no legal name yet and the outgoing preferred name qualifies
 * as a legal name for the new preferred name, it moves into the legal slot.
 * Promoting the legal name itself clears the legal slot and moves the old
 * preferred name into `others`.
 */
export function promotePreferredName(
  parts: { preferred: string; legal?: string; others?: readonly string[] },
  nextPreferred: string,
): PersonNames {
  const next = cleanSpaces(nextPreferred)
  const currentPreferred = cleanSpaces(parts.preferred)
  const currentLegal = parts.legal ? cleanSpaces(parts.legal) : ''
  const currentOthers = dedupeNames(parts.others ?? [])

  if (!next) {
    return {
      preferred: currentPreferred,
      ...(currentLegal ? { legal: currentLegal } : {}),
      others: currentOthers,
    }
  }

  const nextKey = normalizeName(next)
  const prefKey = currentPreferred ? normalizeName(currentPreferred) : ''
  const legalKey = currentLegal ? normalizeName(currentLegal) : ''

  if (prefKey === nextKey) {
    return {
      preferred: currentPreferred,
      ...(currentLegal && legalKey !== nextKey ? { legal: currentLegal } : {}),
      others: currentOthers.filter((name) => normalizeName(name) !== nextKey && normalizeName(name) !== legalKey),
    }
  }

  const promotingLegal = Boolean(currentLegal && legalKey === nextKey)
  const remainingOthers = currentOthers.filter((name) => normalizeName(name) !== nextKey)

  let nextLegal: string | undefined
  const nextOthers: string[] = []

  if (promotingLegal) {
    if (currentPreferred) nextOthers.push(currentPreferred)
  } else if (currentLegal) {
    nextLegal = currentLegal
    if (currentPreferred) nextOthers.push(currentPreferred)
  } else if (currentPreferred) {
    if (isLegalName(currentPreferred, next)) nextLegal = currentPreferred
    else nextOthers.push(currentPreferred)
  }

  nextOthers.push(...remainingOthers)

  const exclude = new Set([nextKey, ...(nextLegal ? [normalizeName(nextLegal)] : [])])
  return {
    preferred: next,
    ...(nextLegal ? { legal: nextLegal } : {}),
    others: dedupeNames(nextOthers).filter((name) => !exclude.has(normalizeName(name))),
  }
}

/**
 * Reorder a person's `name:` list so `preferred` is index 0 while preserving
 * the legal name at index 1 and dropping nothing.
 */
export function reorderPreferredName(names: readonly string[], preferred: string): string[] {
  const trimmed = cleanSpaces(preferred)
  if (!trimmed) return [...names]
  const key = normalizeName(trimmed)
  const match = names.find((name) => normalizeName(name) === key)
  const front = match ? cleanSpaces(match) : trimmed
  const parts = splitPersonNames(names)
  if (parts.preferred && normalizeName(parts.preferred) === key) return [...names]
  return joinPersonNames(promotePreferredName(parts, front))
}

/**
 * Warn when index 0 looks like the formal form of a later name in the list,
 * such as `["Matthew Bell", "Matt Bell"]` or `["Matthew James Bell", "Matt Bell"]`.
 */
export function formalFirstNameWarning(names: readonly string[]): FormalFirstNameWarning | undefined {
  const unique = dedupeNames(names)
  if (unique.length < 2) return undefined
  // A profile that already separates preferred and legal names is not inverted.
  if (splitPersonNames(unique).legal) return undefined

  const first = unique[0]!
  const firstWords = nameWords(first)
  if (firstWords.length < 2) return undefined
  const firstSurname = foldedName(firstWords[firstWords.length - 1]!)
  if (!firstSurname) return undefined

  for (const candidate of unique.slice(1)) {
    const words = nameWords(candidate)
    if (words.length < 2) continue
    if (TITLE_PREFIX.test(candidate)) continue
    if (SINGLE_INITIAL.test(words[0]!) || SINGLE_INITIAL.test(words[words.length - 1]!)) continue
    if (foldedName(words[words.length - 1]!) !== firstSurname) continue
    if (first.length > candidate.length && isLegalName(first, candidate)) {
      return { current: first, suggested: candidate }
    }
  }

  return undefined
}
