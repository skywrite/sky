import { groupKey } from '#shared/models/Group/names.ts'
import type PersonDocument from '#shared/models/Person/document/mod.ts'
import type { ProfileSummary } from './types.ts'

export type ProfileDocument = (id: string) => PersonDocument | undefined

/** Project the same profile evidence for naming a group and resolving its members.
 * A link is relevant only when it connects two people being considered here. */
export function groupProfile(
  person: ProfileSummary,
  document: ProfileDocument,
  roster: ReadonlySet<string>,
  ownerId?: string,
) {
  const doc = document(person.id)
  const labels = (values: string[]) => values.slice(0, 12).map((v) => v.slice(0, 120))
  return {
    name: person.name,
    ...(person.id === ownerId && { owner: true }),
    role: person.title.slice(0, 120),
    organizations: labels(person.current.map((o) => o.name)),
    groups: labels(person.groups ?? []),
    tags: labels([...(doc?.tags ?? [])]),
    linkedMembers: (doc?.relationships ?? [])
      .filter((link) => roster.has(groupKey(link.ref)))
      .map((link) => link.ref)
      .slice(0, 12),
  }
}
