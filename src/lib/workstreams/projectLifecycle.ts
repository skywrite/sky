import { lstat, mkdir, rename, rmdir } from 'node:fs/promises'
import * as path from 'node:path'
import type { PlanningChange } from '#lib/nbfs/planningChanges.ts'
import { normalizeEntityName } from '#lib/notebook/enrich/resolve.ts'
import { projectFolders } from '#lib/notebook/projectFolders.ts'
import { hash, missing, readOptional } from '#lib/outbox/files.ts'
import slugify from '#lib/string/slugify.ts'
import ProjectDocument, { PROJECT_STATUSES, type ProjectStatus } from '#shared/models/Project/mod.ts'
import type { PlainDateTime } from '#universal/dates/nbdt/mod.ts'
import { workstreamFile } from './files.ts'
import { newOverview, overviewFile, overviewSources, updateOverviewHeader } from './notebookOverview.ts'
import { type ProjectEvent, withProjectDays } from './projectEvents.ts'
import type { WorkstreamStore } from './store.ts'
import { WorkstreamError, type Workstream, type WorkstreamRecord } from './types.ts'

export type ProjectNotebook = { projectsDir: string; timeDir: string; when: () => PlainDateTime }
export type StatusChange = {
  state: Exclude<Workstream['state'], 'proposed'>
  note?: string
  at: string
}
export type StatusResult = { workstream: WorkstreamRecord }

/** Scanning a folder and explicitly changing status must use the same vocabulary. */
export const projectState: Record<ProjectStatus, Workstream['state']> = {
  open: 'active',
  hold: 'paused',
  whiteboard: 'proposed',
  completed: 'completed',
  canceled: 'canceled',
}
const folderFor = (state: Workstream['state']) => PROJECT_STATUSES.find((folder) => projectState[folder] === state)!

async function requireVacant(root: string, folder: string) {
  await workstreamFile(root, folder)
  try {
    await lstat(folder)
  } catch (error) {
    if (missing(error)) return
    throw error
  }
  throw new WorkstreamError(
    `“${path.relative(root, folder)}” already exists. Review the two folders before trying again. Nothing was replaced.`,
    409,
  )
}

type SaveProject = (work: Workstream, changes: PlanningChange[]) => Promise<WorkstreamRecord>

/** Project references use the folder slug, independent of the web record's permanent ID and display title. */
export async function publishProject(
  store: WorkstreamStore,
  notebook: ProjectNotebook,
  work: Workstream,
  peers: WorkstreamRecord[],
  events: ProjectEvent[],
  save: SaveProject,
): Promise<WorkstreamRecord> {
  const root = store.notebookRoot
  const { projectsDir, timeDir } = notebook
  const status = folderFor(work.state)
  const archived = status === 'completed' || status === 'canceled'
  const last = events.at(-1)!
  const date = last.when.plainDate
  const parent = path.join(projectsDir, status, archived ? String(date.year) : '')
  const taken = new Set(peers.flatMap((peer) => (peer.project ? [normalizeEntityName(peer.project)] : [])))
  for (const category of PROJECT_STATUSES) {
    const dir = await workstreamFile(root, path.join(projectsDir, category))
    for (const folder of await projectFolders(dir, category === 'completed' || category === 'canceled'))
      taken.add(normalizeEntityName(path.basename(folder)))
  }
  const slug = slugify(work.title, { preserveCase: true }) || work.id
  await workstreamFile(root, parent)
  await mkdir(parent, { recursive: true })
  for (let n = 1; ; n++) {
    const suffix = n === 1 ? '' : '-' + n
    const name = slug.slice(0, 200 - suffix.length) + suffix
    if (taken.has(normalizeEntityName(name))) continue
    const folder = path.join(parent, name)
    try {
      await mkdir(folder)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EEXIST') continue
      throw error
    }
    try {
      const file = await workstreamFile(root, path.join(folder, overviewFile))
      const after = newOverview(
        work,
        name,
        status,
        events[0].when.plainDate,
        date,
        archived && last.kind === status ? last.detail : undefined,
      )
      const linked: Workstream = {
        ...work,
        project: name,
        projectFolder: path.relative(root, folder),
        overviewRevision: hash(after),
        sources: overviewSources(work.sources, path.relative(root, file)),
      }
      return await withProjectDays(store, timeDir, name, events, (days) =>
        save(linked, [{ file, before: undefined, after }, ...days]),
      )
    } catch (error) {
      // Release only this attempt's empty reservation. Never remove a folder with files in it.
      await rmdir(path.join(folder, '_project')).catch(() => {})
      await rmdir(folder).catch(() => {})
      throw error
    }
  }
}

/** Only the status operation may move a notebook folder. Never accept either path from the request. */
export async function moveProject(
  store: WorkstreamStore,
  notebook: ProjectNotebook,
  current: WorkstreamRecord,
  next: Workstream,
  note: string | undefined,
  save: SaveProject,
): Promise<StatusResult> {
  const root = store.notebookRoot
  const name = current.project!
  const { projectsDir, timeDir } = notebook
  const when = notebook.when()
  const date = when.plainDate
  const status = folderFor(next.state)
  const closed = status === 'completed' || status === 'canceled'
  const from = path.resolve(root, current.projectFolder ?? '')
  const parent = path.join(projectsDir, folderFor(current.state))
  const year = path.basename(path.dirname(from))
  const archived = current.state === 'completed' || current.state === 'canceled'
  if (
    !name ||
    path.relative(root, from) !== current.projectFolder ||
    (archived && /^\d{4}$/.test(name) && path.dirname(from) === parent) ||
    name.startsWith('.') ||
    /[/\\\r\n]/.test(name) ||
    (from !== path.join(parent, name) && !(archived && /^\d{4}$/.test(year) && from === path.join(parent, year, name)))
  )
    throw new WorkstreamError(
      'The project folder does not match its status. Check the notebook and reload Projects.',
      409,
    )

  const to = path.join(projectsDir, status, closed ? String(date.year) : '', name)
  const file = await workstreamFile(root, path.join(from, overviewFile))
  const source = await lstat(from).catch((error: unknown) => {
    if (!missing(error)) throw error
  })
  if (!source?.isDirectory())
    throw new WorkstreamError(
      'The project folder moved or is missing. Locate it in your notebook and reload Projects.',
      409,
    )

  // A second live folder would take over this record by name on the next sync.
  for (const live of ['open', 'hold', 'whiteboard']) {
    const candidate = path.join(projectsDir, live, name)
    if (candidate !== from && candidate !== to) await requireVacant(root, candidate)
  }
  await workstreamFile(root, to)
  const original = await readOptional(file)
  const doc = original === undefined ? undefined : ProjectDocument.fromMarkdown(original)
  if (doc?.yamlError)
    throw new WorkstreamError(
      'Fix the YAML at the top of _project/overview.md and try again. The folder has not moved.',
    )
  const target = path.join(to, overviewFile)
  const folder = path.relative(root, to)
  const prefix = path.relative(root, from) + path.sep
  const sources = current.sources.map((source) =>
    source.path.startsWith(prefix) ? { ...source, path: path.join(folder, source.path.slice(prefix.length)) } : source,
  )
  const ref =
    slugify(typeof doc?.name === 'string' && doc.name.trim() ? doc.name : name, { preserveCase: true }) || name
  const event: ProjectEvent = {
    when,
    kind:
      next.state === 'active'
        ? current.state === 'paused'
          ? 'resumed'
          : 'reopened'
        : next.state === 'paused'
          ? 'paused'
          : next.state === 'completed'
            ? 'completed'
            : 'canceled',
    detail: note,
  }
  const after =
    original !== undefined
      ? updateOverviewHeader(original, {
          ...(!doc?.name ? { name } : {}),
          status,
          updated: date.ymd,
          closedReason: closed ? note : undefined,
        })
      : newOverview(next, name, status, undefined, date, closed ? note : undefined)
  const managed = !doc || doc.yaml.workstream === current.id
  if (current.overviewRevision && (original === undefined || hash(original) !== current.overviewRevision))
    throw new WorkstreamError('The overview changed. Reload Projects and review it before trying again.', 409)
  return withProjectDays(store, timeDir, ref, [event], async (days) => {
    await mkdir(path.dirname(to), { recursive: true })
    await requireVacant(root, to)
    await rename(from, to)
    try {
      const workstream = await save(
        {
          ...next,
          projectFolder: folder,
          overviewRevision: managed ? hash(after) : undefined,
          sources: overviewSources(sources, path.relative(root, target)),
        },
        [{ file: target, before: original, after }, ...days],
      )
      return { workstream }
    } catch (error) {
      // The coordinated write has already restored the overview and day bytes.
      await requireVacant(root, from)
      await rename(to, from)
      throw error
    }
  })
}
