import * as path from 'node:path'
import { canvasLinks, canvasRefs, emptyCanvas } from '#shared/models/Canvas/mod.ts'
import { groupCanvas, profileRefs } from '#shared/models/Group/canvas.ts'
import { groupDirectory, type Group } from '#shared/models/Group/mod.ts'
import { groupKey, groupNames } from '#shared/models/Group/names.ts'
import type Document from '#shared/models/Markdown/Document/mod.ts'
import type MarkdownStore from '#shared/models/Markdown/Store/mod.ts'
import { docToPerson } from './person.ts'
import { limitResults } from './shared.ts'

export interface GroupFilter {
  name?: string
  nameContains?: string
  org?: string
}

function readCanvas(group: Group, store: MarkdownStore) {
  if (!group.file || !store.groupsDir) return emptyCanvas()
  const root = path.dirname(store.groupsDir)
  let paths: Map<string, string | undefined> | undefined
  return (
    groupCanvas(group.file.doc.yaml.canvas, (id) => {
      if (!paths) {
        const people = store.people
          .getAll()
          .toArray()
          .map(({ path: file, doc }) => ({
            id: path.relative(root, file).split(path.sep).join('/'),
            name: doc.name,
            aliases: [...doc.names.slice(1), ...groupNames(doc.alt?.split(';')), ...groupNames(doc.yaml.names)],
          }))
        const refs = profileRefs(people)
        paths = new Map(people.map((p) => [p.id, refs.nameFor(p)]))
      }
      return paths.get(id)
    }).canvas ?? emptyCanvas()
  )
}

export function groupsResolver(store: MarkdownStore) {
  return (args: { where?: GroupFilter; limit?: number }, gqlCtx?: unknown, info?: unknown) => {
    const { where } = args
    const groups = [...groupDirectory(store).values()].filter(
      ({ name, org }) =>
        (where?.name == null || groupKey(name) === groupKey(where.name)) &&
        (!where?.nameContains || groupKey(name).includes(groupKey(where.nameContains))) &&
        (!where?.org || groupKey(org ?? '') === groupKey(where.org)),
    )
    groups.sort((a, b) => a.name.localeCompare(b.name))
    return limitResults(groups, args, 'group', gqlCtx, info).map((group) => ({
      name: group.name,
      org: group.org,
      conflict: Boolean(group.conflict),
      path: group.file?.path,
      markdown: group.file?.doc.markdown,
      memberCount: group.members.length,
      connections: ({ offset = 0, limit = 100 }: { offset?: number; limit?: number } = {}) => {
        const start = Math.max(0, offset)
        return readCanvas(group, store).connections.slice(start, start + Math.max(0, limit))
      },
      canvasRefs: ({ offset = 0, limit = 100 }: { offset?: number; limit?: number } = {}) => {
        const start = Math.max(0, offset)
        return canvasRefs(readCanvas(group, store)).slice(start, start + Math.max(0, limit))
      },
      members: ({ offset, limit }: { offset?: number; limit?: number } = {}) => {
        const start = Math.max(0, offset ?? 0)
        const end = limit == null ? undefined : start + Math.max(0, limit)
        return group.members.slice(start, end).map(({ doc, path }) => docToPerson(doc, path))
      },
    }))
  }
}

function mentionsMember(doc: Document, group: Group): boolean {
  const matches = (value: unknown) => typeof value === 'string' && group.aliases.has(groupKey(value))
  for (const key of ['who', 'from', 'to', 'cc']) {
    const field = doc.yaml[key]
    if (
      Array.isArray(field)
        ? field.some(matches)
        : typeof field === 'string' && (matches(field) || field.split(',').some(matches))
    )
      return true
  }
  for (const ref of doc.rel) if (matches(ref)) return true
  return canvasLinks(doc.yaml.canvas).some(matches)
}

/** Compile once per root. Explicit links and evidence about one member answer different questions. */
export function groupPredicate(store: MarkdownStore, involved?: string, about?: string) {
  const directory = groupDirectory(store)
  const members = involved == null ? undefined : directory.get(groupKey(involved))
  const target = about == null ? undefined : directory.get(groupKey(about))
  if ((involved != null && !members) || (about != null && !target)) return () => false
  return (doc: Document) => {
    if (members && !mentionsMember(doc, members)) return false
    if (!target) return true
    for (const ref of [...doc.rel, ...canvasLinks(doc.yaml.canvas)]) {
      if (!ref.startsWith('groups/')) continue
      if (groupKey(ref.slice('groups/'.length)) === groupKey(target.name)) return true
      const resolved = store.resolve(ref)
      if (resolved.type === 'group' && target.file?.path === resolved.path) return true
    }
    return false
  }
}
