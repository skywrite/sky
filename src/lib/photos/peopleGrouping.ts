/**
 * Resolve tagged people in a photo into clean filename labels:
 * - 1–3 distinct people: individual first names (disambiguating shared first names by surname initial).
 * - 4+ distinct people: smart group/family collapse — matching Sky Group(s) first, then 1–2 shared
 *   surnames (e.g. "Smith family" or "Smith and Jones families"), falling back to "Group" for mixed crowds.
 */

import * as path from 'node:path'
import slugify from '#lib/string/slugify.ts'
import { groupDirectory } from '#shared/models/Group/mod.ts'
import { groupKey } from '#shared/models/Group/names.ts'
import type MarkdownStore from '#shared/models/Markdown/Store/mod.ts'

export interface PhotoGroupInfo {
  name: string
  /** Normalized (`groupKey`) member display names and unambiguous aliases. */
  memberKeys: ReadonlySet<string>
  memberCount: number
}

export interface ParsedPersonRef {
  raw: string
  /** Normalized full-name key for deduplication and group lookup. */
  key: string
  firstName: string
  surname: string
}

export type PeopleFilenameGrouping =
  | {
      kind: 'individuals'
      /** Natural labels for prompt/filename (e.g. `['Jane', 'Maya']`). */
      names: string[]
      /** Filename segment (e.g. `Jane`, `Jane-and-Maya`, `Jane-Maya-Alex`). */
      segment: string
      count: number
    }
  | {
      kind: 'group'
      /** Human-readable group/family label (e.g. `Smith and Jones families`, `Atlas Team`, `Group`). */
      label: string
      /** Slugified filename segment (e.g. `Smith-and-Jones-families`, `Atlas-Team`, `Group`). */
      segment: string
      count: number
    }

const NAME_SUFFIXES = new Set(['jr', 'sr', 'ii', 'iii', 'iv', 'v', 'phd', 'md', 'esq'])

/** Parse a `rel` entry into first name + surname, skipping non-person paths (`projects/...`, `places/...`). */
export function parsePersonRef(entry: string): ParsedPersonRef | null {
  const trimmed = entry.trim()
  if (!trimmed) return null
  const normalized = trimmed.replaceAll('\\', '/')
  const hadPeoplePrefix = /^people\//i.test(normalized)
  let stripped = normalized
    .replace(/^people\//i, '')
    .replace(/\.md$/i, '')
    .trim()
  if (!stripped) return null
  if (hadPeoplePrefix) {
    // Support hierarchical Sky People paths (`people/2024/ja/Jane-Doe.md`) while rejecting traversal segments.
    const parts = stripped.split('/').filter(Boolean)
    if (parts.length === 0 || parts.some((p) => p === '.' || p === '..')) return null
    stripped = parts.at(-1)!
  } else if (stripped.includes('/')) {
    return null
  }

  const normalizedWords = (hadPeoplePrefix ? stripped.replaceAll('-', ' ') : stripped)
    .replaceAll('_', ' ')
    .replaceAll(',', ' ')
    .split(/\s+/)
    .map((w) => w.trim())
    .filter(Boolean)

  if (normalizedWords.length === 0) return null
  const firstToken = slugify(normalizedWords[0]!, { preserveCase: true })
  if (!firstToken || !/[A-Za-z]/.test(firstToken)) return null

  const trailing = normalizedWords.slice(1).filter((w) => {
    const clean = w.replace(/\./g, '').toLowerCase()
    return clean.length > 0 && !NAME_SUFFIXES.has(clean)
  })
  const rawLast = trailing.at(-1) ?? ''
  const surnameToken = rawLast ? slugify(rawLast, { preserveCase: true }) : ''
  const surname = surnameToken && /[A-Za-z]/.test(surnameToken) ? surnameToken : ''
  const display = [normalizedWords[0]!, ...trailing].join(' ')

  return {
    raw: trimmed,
    key: groupKey(display),
    firstName: firstToken,
    surname,
  }
}

/** Extract deduplicated distinct people from `rel` entries (preserving two people who share a first name). */
export function parseDistinctPeople(people: readonly string[]): ParsedPersonRef[] {
  const out: ParsedPersonRef[] = []
  const seen = new Set<string>()
  for (const entry of people) {
    const parsed = parsePersonRef(entry)
    if (!parsed || seen.has(parsed.key)) continue
    seen.add(parsed.key)
    out.push(parsed)
  }
  return out
}

/** Build lightweight Sky Group matching metadata from a live `MarkdownStore`. */
export function photoGroupsFromStore(store?: MarkdownStore | null): PhotoGroupInfo[] {
  if (!store) return []
  const out: PhotoGroupInfo[] = []
  for (const group of groupDirectory(store).values()) {
    if (group.members.length < 2) continue
    const memberKeys = new Set<string>()
    for (const alias of group.aliases) memberKeys.add(alias)
    for (const member of group.members) {
      const name = typeof member.doc.name === 'string' ? member.doc.name : ''
      if (name) memberKeys.add(groupKey(name))
      const base = path.basename(member.path, '.md').replaceAll('-', ' ').trim()
      if (base) memberKeys.add(groupKey(base))
    }
    out.push({ name: group.name, memberKeys, memberCount: group.members.length })
  }
  return out
}

function combineTwoGroupNames(first: string, second: string): string {
  const familyRe = /\s+family$/i
  if (familyRe.test(first) && familyRe.test(second)) {
    return `${first.replace(familyRe, '')} and ${second.replace(familyRe, '')} families`
  }
  return `${first} and ${second}`
}

function matchSkyGroups(distinct: readonly ParsedPersonRef[], groups: readonly PhotoGroupInfo[]): string | null {
  if (groups.length === 0 || distinct.length < 4) return null

  const scored = groups
    .map((group) => {
      const matchedIndices: number[] = []
      for (let i = 0; i < distinct.length; i++) {
        if (group.memberKeys.has(distinct[i]!.key)) matchedIndices.push(i)
      }
      return { group, matchedIndices, firstIndex: matchedIndices[0] ?? Number.POSITIVE_INFINITY }
    })
    .filter((item) => item.matchedIndices.length >= 2)

  if (scored.length === 0) return null

  // 1. Single group covering all or nearly all tagged people (>= 80% and at most 1 non-member).
  const singleCandidates = scored
    .filter(
      (item) =>
        item.matchedIndices.length >= 3 &&
        item.matchedIndices.length >= Math.ceil(distinct.length * 0.8) &&
        distinct.length - item.matchedIndices.length <= 1,
    )
    .toSorted(
      (a, b) =>
        b.matchedIndices.length - a.matchedIndices.length ||
        a.group.memberCount - b.group.memberCount ||
        a.group.name.length - b.group.name.length ||
        a.group.name.localeCompare(b.group.name),
    )
  if (singleCandidates[0]) return singleCandidates[0].group.name

  // 2. Two Sky Groups whose union covers everyone (or >= 85% with <= 1 uncovered guest),
  //    with each group uniquely contributing at least 2 people.
  let bestPair: { label: string; covered: number; totalMembers: number } | null = null
  for (let i = 0; i < scored.length; i++) {
    const a = scored[i]!
    const aSet = new Set(a.matchedIndices)
    for (let j = i + 1; j < scored.length; j++) {
      const b = scored[j]!
      const union = new Set([...a.matchedIndices, ...b.matchedIndices])
      const covered = union.size
      if (covered < Math.ceil(distinct.length * 0.85) || distinct.length - covered > 1) continue
      const aOnly = a.matchedIndices.filter((idx) => !b.matchedIndices.includes(idx)).length
      const bOnly = b.matchedIndices.filter((idx) => !aSet.has(idx)).length
      if (aOnly < 2 || bOnly < 2) continue
      const [first, second] = a.firstIndex <= b.firstIndex ? [a, b] : [b, a]
      const totalMembers = a.group.memberCount + b.group.memberCount
      if (
        !bestPair ||
        covered > bestPair.covered ||
        (covered === bestPair.covered && totalMembers < bestPair.totalMembers)
      ) {
        bestPair = {
          label: combineTwoGroupNames(first.group.name, second.group.name),
          covered,
          totalMembers,
        }
      }
    }
  }
  return bestPair?.label ?? null
}

function matchSharedSurnames(distinct: readonly ParsedPersonRef[]): string | null {
  if (distinct.length < 4) return null
  const bySurname = new Map<string, { display: string; count: number; firstIndex: number }>()
  for (let i = 0; i < distinct.length; i++) {
    const person = distinct[i]!
    if (!person.surname) continue
    const key = person.surname.toLowerCase()
    const existing = bySurname.get(key)
    if (existing) existing.count++
    else bySurname.set(key, { display: person.surname, count: 1, firstIndex: i })
  }

  const families = [...bySurname.values()]
    .filter((f) => f.count >= 2)
    .toSorted((a, b) => b.count - a.count || a.firstIndex - b.firstIndex)

  if (families.length === 0) return null

  // 1. One dominant surname covers >= 75% of people with at most 1 outside guest (e.g. 4 Smiths or 3 Smiths + 1 guest).
  const top = families[0]!
  if (top.count >= 3 && top.count >= Math.ceil(distinct.length * 0.75) && distinct.length - top.count <= 1) {
    return `${top.display} family`
  }

  // 2. Two family surnames (each >= 2 people) together cover >= 80% with at most 1 outside guest
  //    (e.g. 3 Riveras + 5 Does -> "Rivera and Doe families"). Order by first appearance for stability as more members are tagged.
  if (families.length >= 2) {
    const second = families[1]!
    const covered = top.count + second.count
    if (covered >= Math.ceil(distinct.length * 0.8) && distinct.length - covered <= 1) {
      const [first, next] = top.firstIndex <= second.firstIndex ? [top, second] : [second, top]
      return `${first.display} and ${next.display} families`
    }
  }

  return null
}

/**
 * Resolve tagged people into either individual names (1–3 people) or a smart group/family label (4+ people).
 * Returns `null` when no valid person names are present.
 */
export function resolvePeopleFilenameGrouping(
  people: readonly string[],
  options: { groups?: readonly PhotoGroupInfo[] } = {},
): PeopleFilenameGrouping | null {
  const distinct = parseDistinctPeople(people)
  if (distinct.length === 0) return null

  if (distinct.length <= 3) {
    // Disambiguate duplicate first names in small photos with surname initial (e.g. `Alex-W` and `Alex-D`).
    const firstCounts = new Map<string, number>()
    for (const p of distinct) {
      const k = p.firstName.toLowerCase()
      firstCounts.set(k, (firstCounts.get(k) ?? 0) + 1)
    }
    const labels: string[] = []
    const seenLabel = new Set<string>()
    for (const p of distinct) {
      const dup = (firstCounts.get(p.firstName.toLowerCase()) ?? 0) > 1
      const label = dup && p.surname ? `${p.firstName}-${p.surname[0]!.toUpperCase()}` : p.firstName
      const key = label.toLowerCase()
      if (seenLabel.has(key)) continue
      seenLabel.add(key)
      labels.push(label)
    }
    if (labels.length === 0) return null
    const segment =
      labels.length === 1 ? labels[0]! : labels.length === 2 ? `${labels[0]}-and-${labels[1]}` : labels.join('-')
    return { kind: 'individuals', names: labels, segment, count: distinct.length }
  }

  const label = matchSkyGroups(distinct, options.groups ?? []) ?? matchSharedSurnames(distinct) ?? 'Group'
  const segment = slugify(label, { preserveCase: true }) || 'Group'
  return { kind: 'group', label, segment, count: distinct.length }
}

const GENERIC_GROUP_LEAD_WORDS = new Set([
  'a',
  'the',
  'group',
  'family',
  'families',
  'friends',
  'people',
  'crowd',
  'team',
  'everyone',
])

const NATURAL_JOIN_LEAD_WORDS = new Set([
  'at',
  'on',
  'in',
  'by',
  'near',
  'with',
  'around',
  'under',
  'over',
  'beside',
  'outside',
  'inside',
  'along',
  'during',
  'after',
  'before',
  'smiling',
  'sitting',
  'standing',
  'playing',
  'hiking',
  'eating',
  'dining',
  'celebrating',
  'posing',
  'walking',
  'enjoying',
  'watching',
  'visiting',
  'gathered',
  'relaxing',
  'swimming',
  'skiing',
  'boating',
  'camping',
  'flying',
  'running',
  'laughing',
])

/**
 * Combine a locally derived group/family filename segment (e.g. `Smith-and-Jones-families` or `Group`)
 * with a model-described scene phrase (e.g. `Group smiling at sunny park`), stripping redundant
 * generic group lead words and choosing `-` vs `_` cleanly.
 */
export function combineGroupSegmentWithScene(groupSegment: string, sceneSlug: string): string {
  const words = sceneSlug.split('-').filter(Boolean)
  if (words.length === 0) return groupSegment

  // If the scene already begins with the exact group segment, avoid duplicating it.
  if (sceneSlug.toLowerCase() === groupSegment.toLowerCase()) return groupSegment
  if (sceneSlug.toLowerCase().startsWith(`${groupSegment.toLowerCase()}-`)) return sceneSlug
  if (sceneSlug.toLowerCase().startsWith(`${groupSegment.toLowerCase()}_`)) return sceneSlug

  // Strip generic leading crowd nouns ("A-group-of-friends-at-the-beach" -> "at-the-beach").
  let idx = 0
  while (idx < words.length) {
    const lower = words[idx]!.toLowerCase()
    if (GENERIC_GROUP_LEAD_WORDS.has(lower)) {
      idx++
      if (words[idx]?.toLowerCase() === 'of' || words[idx]?.toLowerCase() === 'and') idx++
      continue
    }
    break
  }

  const trimmed = words.slice(idx)
  if (trimmed.length === 0) return groupSegment

  const firstLower = trimmed[0]!.toLowerCase()
  if (NATURAL_JOIN_LEAD_WORDS.has(firstLower)) {
    return `${groupSegment}-${[firstLower, ...trimmed.slice(1)].join('-')}`
  }
  return `${groupSegment}_${trimmed.join('-')}`
}
