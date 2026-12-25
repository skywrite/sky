import type { WorkstreamRecord } from '#lib/workstreams/types.ts'

type RouteProject = Pick<WorkstreamRecord, 'id' | 'project'>

// The notebook folder survives title edits and moves between open and closed.
// Older standalone workstreams only have their creation ID to derive a name from.
export function projectRoutes(items: readonly RouteProject[], deleted: readonly { id: string }[] = []) {
  const reserved = new Set([...items, ...deleted].map((item) => item.id))
  const folders = new Set(items.map((item) => item.project))
  const ids = new Map<string, string | null>()
  for (const { id, project } of items) {
    const name = project ?? id.replace(/^\d{4}-\d{2}-\d{2}_(?:\d{2}-\d{2}-\d{2}|\d{6})_/, '')
    // Never take over an existing ID or let a guessed name shadow a real folder.
    if (reserved.has(name) || (!project && folders.has(name))) continue
    if (!name || name === '.' || name === '..' || name.includes('/')) continue
    ids.set(name, ids.has(name) ? null : id)
  }
  const names = new Map<string, string>()
  for (const [name, id] of ids) if (id) names.set(id, name)
  const nameFor = (id: string) => names.get(id) ?? id
  return {
    idFor: (name: string) => ids.get(name) ?? name,
    nameFor,
    href: (id: string, activityId?: string) =>
      '/projects/' +
      encodeURIComponent(nameFor(id)) +
      (activityId ? '?activity=' + encodeURIComponent(activityId) : ''),
  }
}

export function projectDraftHref(id: string, parent?: string) {
  const path = '/projects/new/' + encodeURIComponent(id)
  return parent ? path + '?parent=' + encodeURIComponent(parent) : path
}

// Day files still link to /workstreams/<id>. Old draft bookmarks use ?new=1.
export function legacyProjectHref({ pathname, search, hash }: Location) {
  if (!/^\/(projects|workstreams)(\/|$)/.test(pathname)) return
  const path = pathname.replace(/^\/workstreams/, '/projects')
  const params = new URLSearchParams(search)
  if (!/^\/projects\/?$/.test(path) || params.get('new') !== '1')
    return path !== pathname ? path + search + hash : undefined
  const id = params.get('draft') || crypto.randomUUID()
  params.delete('new')
  params.delete('draft')
  return projectDraftHref(id) + (params.size ? '?' + params : '') + hash
}
