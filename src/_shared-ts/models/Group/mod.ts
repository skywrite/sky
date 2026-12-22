import type Document from '#shared/models/Markdown/Document/mod.ts'
import type MarkdownStore from '#shared/models/Markdown/Store/mod.ts'
import type PersonDocument from '#shared/models/Person/document/mod.ts'
import { groupKey, groupNames } from './names.ts'

export interface Group {
  name: string
  org?: string
  file?: { doc: Document; path: string }
  conflict?: boolean
  members: Array<{ doc: PersonDocument; path: string }>
  /** Exact, unambiguous spellings only. An alias shared with a nonmember is insufficient evidence. */
  aliases: Set<string>
}

const cache = new WeakMap<MarkdownStore, { version: number; directory: Map<string, Group> }>()

/** Keep empty groups and names written directly on people, including people with no recent activity. */
export function groupDirectory(store: MarkdownStore): ReadonlyMap<string, Group> {
  const hit = cache.get(store)
  if (hit?.version === store.version) return hit.directory
  const directory = new Map<string, Group>()
  const ensure = (name: string): Group => {
    const key = groupKey(name)
    let group = directory.get(key)
    if (!group) {
      group = { name, members: [], aliases: new Set() }
      directory.set(key, group)
    }
    return group
  }
  for (const file of store.groups.getAll().toArray()) {
    const [name] = groupNames(file.doc.yaml.name)
    if (!name || file.doc.yamlError) continue
    const group = ensure(name)
    if (group.file || group.conflict) {
      group.conflict = true
      delete group.file
      delete group.org
      continue
    }
    group.file = file
    const org = file.doc.yaml.org
    if (typeof org === 'string' && org.trim()) group.org = org.trim()
  }

  // Count aliases across the entire notebook, including people outside every group.
  const aliases = new Map<string, Group[] | null>()
  for (const person of store.people.getAll().toArray()) {
    const { doc } = person
    const memberships = groupNames(doc.yaml.groups).map(ensure)
    for (const group of memberships) group.members.push(person)
    const alt = typeof doc.yaml.alt === 'string' ? doc.yaml.alt.split(';') : doc.yaml.alt
    const spellings = [doc.yaml.name, alt, doc.yaml.names].flatMap(groupNames)
    for (const key of new Set(spellings.map(groupKey))) {
      aliases.set(key, aliases.has(key) ? null : memberships)
    }
  }
  for (const group of directory.values()) {
    group.members.sort((a, b) => String(a.doc.name).localeCompare(String(b.doc.name)) || a.path.localeCompare(b.path))
  }
  for (const [alias, memberships] of aliases) {
    if (memberships) for (const group of memberships) group.aliases.add(alias)
  }
  cache.set(store, { version: store.version, directory })
  return directory
}
