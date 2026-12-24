import { profileRefs } from '#shared/models/Group/canvas.ts'
import type { ZonedDateTime } from '#universal/dates/nbdt/mod.ts'
import { type PeopleIndex, profileHref } from '../people/types.ts'
import type { NeedDue, NeedName, NeedSentence } from './types.ts'
import { sayDue } from './when.ts'

/** The page a name opens, or null for one Sky has no page for. */
export type LinkOf = (name: string) => string | null

/** Every person and organization by name and alias. A name two of them share opens neither. */
export function profileLinks({ people, orgs }: Pick<PeopleIndex, 'people' | 'orgs'>): LinkOf {
  const all = [...people, ...orgs]
  const refs = profileRefs(all)
  const hrefs = new Map(all.map((profile) => [profile.id, profileHref(profile)]))
  return (name) => hrefs.get(refs.resolve(name) ?? '') ?? null
}

/** Fills a sentence's blanks and links the names in it. Names without a page stay plain words. */
export function sentence(
  template: string,
  names: { fill?: Record<string, string>; also?: string[]; linkOf: LinkOf },
): NeedSentence {
  const fill = names.fill ?? {}
  const text = template.replace(/\{(\w+)\}/g, (_, slot: string) => fill[slot] ?? 'Someone').trim()
  const links = new Map<string, NeedName>()
  for (const name of [...Object.values(fill), ...(names.also ?? [])]) {
    const href = text.includes(name) ? names.linkOf(name) : null
    if (href) links.set(name, { name, href })
  }
  return { text: /[.?!…]$/.test(text) ? text : `${text}.`, names: [...links.values()] }
}

export const dueFields = (at: string | null | undefined, now: ZonedDateTime): { due?: NeedDue } =>
  at ? { due: sayDue(at, now) } : {}

/** Needed today, or missed so recently that acting now still helps. */
export function pressing(at: string | null | undefined, now: ZonedDateTime): boolean {
  if (!at) return false
  const { plainDate: today } = now.plainDateTime
  const day = at.slice(0, 10)
  return day <= today.ymd && day >= today.addDays(-2).ymd
}
