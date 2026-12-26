import { contactEmails } from '#lib/calendarScheduler/people.ts'
import { normalizeName } from '#shared/models/Store/normalize.ts'
import type PeopleStore from '#shared/models/Store/PeopleStore/mod.ts'
import { FAMILIAR_NAME_THRESHOLD, isFamily } from '../../scoring/familiarity.ts'
import type { PersonScore } from '../../scoring/ScoringStore.ts'

interface AttendeeName {
  full: string
  familiar: string
  shorten: boolean
}

/** One person on a calendar event or an email, as the source gave them. */
export interface Attendee {
  email: string
  name?: string
  self?: boolean
}

export interface AttendeeNameOptions {
  /**
   * Only shorten to a short name that is explicitly listed on the profile and uniquely resolves
   * back to it in PeopleStore. Used when writing YAML frontmatter references (e.g. email captures)
   * so captured names never become unresolved bare first names.
   */
  resolvableOnly?: boolean
}

/**
 * Read the current contacts once per schedule or email capture; only explicit
 * email matches identify a person.
 */
export function createAttendeeNames(
  people?: PeopleStore | null,
  scores: readonly Pick<PersonScore, 'name' | 'familiarityScore'>[] = [],
  options: AttendeeNameOptions = {},
): (attendees: readonly Attendee[]) => string[] {
  const byName = new Map(scores.map((person) => [normalizeName(person.name), person.familiarityScore ?? 0]))
  const profiles = [...(people?.getAll() ?? [])]
  const owners = new Map<string, Set<string>>()
  for (const { doc, path } of profiles) {
    const indexedNames = [...doc.names, ...(doc.alt ? [doc.alt] : [])].filter(
      (name): name is string => typeof name === 'string',
    )
    for (const name of indexedNames) {
      const key = normalizeName(name)
      const files = owners.get(key) ?? new Set<string>()
      files.add(path)
      owners.set(key, files)
    }
  }
  const byEmail = new Map<string, AttendeeName | null>()
  for (const { doc } of profiles) {
    const names = [...doc.names, ...(doc.alt ? [doc.alt] : [])]
      .filter((name): name is string => typeof name === 'string')
      .map((name) => name.trim())
      .filter((name) => name.length > 0 && !/[\/@]/.test(name))
    const preferred = names[0]
    // An explicit short alias wins. Preserve compound given names recorded before a longer name.
    const explicitShort = names.find((name) => !/\s/.test(name) || names.some((other) => other.startsWith(`${name} `)))
    const familiar = options.resolvableOnly
      ? explicitShort && owners.get(normalizeName(explicitShort))?.size === 1
        ? explicitShort
        : preferred
      : (explicitShort ?? preferred?.split(/\s+/)[0])
    const full = names.find((name) => name !== familiar && /\s/.test(name)) ?? preferred
    // Scores already combine aliases. Take one total, and never borrow a shared name's score.
    const familiarity = Math.max(
      0,
      ...doc.names
        .filter((name): name is string => typeof name === 'string')
        .map(normalizeName)
        .filter((name) => owners.get(name)?.size === 1)
        .map((name) => byName.get(name) ?? 0),
    )
    // Family go by their first names whatever contact is logged; everyone else earns it by contact
    const shorten = familiarity >= FAMILIAR_NAME_THRESHOLD || isFamily(doc.tags)
    const name = full && familiar ? { full, familiar, shorten } : null
    for (const email of contactEmails(doc.yaml['email'])) {
      // A shared address identifies no single person, regardless of profile order or interaction score.
      byEmail.set(email, byEmail.has(email) ? null : name)
    }
  }
  return (attendees) => {
    const names = attendees
      .filter((attendee) => !attendee.self)
      .map((attendee): AttendeeName => {
        const known = byEmail.get(attendee.email.trim().toLowerCase())
        if (known) return known
        const fallback = attendee.name?.trim() || attendee.email
        return { full: fallback, familiar: fallback, shorten: false }
      })
    const counts = new Map<string, number>()
    for (const { familiar } of names) {
      const key = familiar.toLowerCase()
      counts.set(key, (counts.get(key) ?? 0) + 1)
    }
    return names.map(({ full, familiar, shorten }) =>
      !shorten || counts.get(familiar.toLowerCase())! > 1 ? full : familiar,
    )
  }
}
