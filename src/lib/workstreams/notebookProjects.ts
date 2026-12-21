import { randomUUID } from 'node:crypto'
import * as path from 'node:path'
import { projectFolders, projectScope } from '#lib/notebook/projectFolders.ts'
import { hash, readOptional } from '#lib/outbox/files.ts'
import ProjectDocument, { type ProjectStatus } from '#shared/models/Project/mod.ts'
import { overviewSources } from './notebookOverview.ts'
import { projectState } from './projectLifecycle.ts'
import { type WorkstreamStore, workstreamNow } from './store.ts'
import { Id, WorkstreamError, type WorkstreamRecord } from './types.ts'

/** A project as its folder in the notebook defines it. */
export type NotebookProject = {
  /** The folder's name. It is the name every `projects/<name>` reference in the notebook uses. */
  name: string
  status: ProjectStatus
  /** Its folder, relative to the notebook. */
  folder: string
  /** Its overview, relative to the notebook, when it has one. A folder alone is already a project. */
  overview: string | null
  web?: { id: string; title?: string; revision: string }
  intent: string
  outcome: string
}

export type ProjectSyncProblem = { path: string; message: string }

/** Where the same name appears twice, the folder still being worked on is the project. */
const LIVE: ProjectStatus[] = ['open', 'hold', 'whiteboard']
const CLOSED: ProjectStatus[] = ['completed', 'canceled']
type Parsed = { web?: NotebookProject['web']; text: string; intent: string; outcome: string; problem?: string }
/** The page asks every few seconds. An overview is parsed again only when its text changes. */
const parsed = new Map<string, Parsed>()

function parse(file: string, text: string): Parsed {
  const known = parsed.get(file)
  if (known?.text === text) return known
  const doc = ProjectDocument.fromMarkdown(text)
  const next: Parsed = doc.yamlError
    ? { text, intent: '', outcome: '', problem: 'This project’s overview has invalid YAML frontmatter.' }
    : {
        text,
        ...projectScope(doc.markdown),
        web:
          typeof doc.yaml.workstream === 'string'
            ? {
                id: doc.yaml.workstream,
                title: /^# (.+)$/m.exec(doc.markdown)?.[1]?.trim().slice(0, 200),
                revision: hash(text),
              }
            : undefined,
      }
  parsed.set(file, next)
  return next
}

/** Read the projects in the given status folders. An overview that cannot be parsed is reported, never guessed at. */
export async function readNotebookProjects(
  projectsDir: string,
  notebookRoot: string,
  statuses: ProjectStatus[],
  preferred?: ReadonlySet<string>,
): Promise<{ projects: NotebookProject[]; problems: ProjectSyncProblem[] }> {
  const projects: NotebookProject[] = []
  const problems: ProjectSyncProblem[] = []
  for (const status of statuses) {
    for (const folder of await projectFolders(path.join(projectsDir, status), CLOSED.includes(status))) {
      const name = path.basename(folder)
      const duplicate = projects.findIndex((project) => project.name === name)
      if (duplicate !== -1) {
        if (!preferred?.has(path.relative(notebookRoot, folder))) continue
        projects.splice(duplicate, 1)
      }
      const file = path.join(folder, '_project', 'overview.md')
      const text = await readOptional(file)
      const overview = text === undefined ? null : path.relative(notebookRoot, file)
      const result = text === undefined ? { intent: '', outcome: '' } : parse(file, text)
      if ('problem' in result && result.problem) problems.push({ path: overview!, message: result.problem })
      projects.push({
        name,
        status,
        folder: path.relative(notebookRoot, folder),
        overview,
        ...('web' in result && result.web ? { web: result.web } : {}),
        intent: result.intent,
        outcome: result.outcome,
      })
    }
  }
  return { projects, problems }
}

/** The slug stays stable across title edits. Never truncate the saved brief to the enrichment excerpt on a poll. */
function fromFolder(record: WorkstreamRecord | null, project: NotebookProject) {
  const managed = project.web && project.web.id === record?.id ? project.web : undefined
  const unchanged = managed && record?.overviewRevision === managed.revision
  return {
    title: unchanged ? record.title : project.web?.title || project.name,
    intent: unchanged ? record.intent : project.intent,
    outcome: unchanged ? record.outcome : project.outcome,
    state: projectState[project.status],
    projectFolder: project.folder,
    overviewRevision: managed?.revision,
    sources: overviewSources(record?.sources ?? [], project.overview),
  }
}

type SyncOptions = {
  store: WorkstreamStore
  projectsDir: string
  now?: () => string
  /** Wraps each creation so the new project gets a place on the Map, as work started on the page does. */
  place?: (create: () => Promise<WorkstreamRecord>) => Promise<unknown>
}

const passes = new Map<string, Promise<ProjectSyncProblem[]>>()

/**
 * Make the saved work follow the notebook's project folders. The direction is one way: a folder defines a project's
 * name, outcome and status, and the record that holds its activities, history and Sky settings copies them.
 *
 * Every open project gets a record the first time it is seen. A project that later moves to another status folder
 * keeps its record, in the matching state. Nothing in the notebook is written.
 */
export function syncNotebookProjects(options: SyncOptions): Promise<ProjectSyncProblem[]> {
  const key = options.store.stateDir
  const running = passes.get(key)
  if (running) return running
  const pass = sync(options).finally(() => passes.delete(key))
  passes.set(key, pass)
  return pass
}

async function sync({ store, projectsDir, now = workstreamNow, place }: SyncOptions): Promise<ProjectSyncProblem[]> {
  // Take revisions before looking at folders. A concurrent status change then invalidates a stale scan.
  const records = (await store.list()).filter((record) => record.project)
  const live = await readNotebookProjects(projectsDir, store.notebookRoot, LIVE)
  const problems = [...live.problems]
  const byName = new Map(live.projects.map((project) => [project.name, project]))
  // Closed folders hold years of history. Read them only to find a project the page already knows.
  if (records.some((record) => !byName.has(record.project!))) {
    // The same name may have been archived in a previous year.
    const preferred = new Set(records.map((record) => record.projectFolder ?? ''))
    const closed = await readNotebookProjects(projectsDir, store.notebookRoot, CLOSED, preferred)
    for (const project of closed.projects) if (!byName.has(project.name)) byName.set(project.name, project)
  }
  const known = new Set(records.map((record) => record.project))
  for (const project of live.projects) {
    if (project.status !== 'open' || known.has(project.name)) continue
    const at = now()
    const create = () =>
      store.create(
        {
          // The name is the project's identity everywhere else in the notebook, so it is the identity here too.
          ...(Id.safeParse(project.name).success ? { id: project.name } : {}),
          project: project.name,
          ...fromFolder(null, project),
          history: [
            {
              id: randomUUID(),
              at,
              actor: 'human',
              kind: 'created',
              summary: 'Added from its project folder in your notebook.',
            },
          ],
        },
        at,
      )
    try {
      await (place ? place(create) : create())
    } catch (error) {
      if (!(error instanceof WorkstreamError)) throw error
      problems.push({ path: project.folder, message: error.message })
    }
  }
  for (const record of records) {
    const project = byName.get(record.project!)
    // A folder that was renamed or removed outside Sky: the work keeps what it last knew.
    if (!project) continue
    const next = fromFolder(record, project)
    const same =
      record.title === next.title &&
      record.intent === next.intent &&
      record.outcome === next.outcome &&
      record.state === next.state &&
      record.projectFolder === next.projectFolder &&
      record.overviewRevision === next.overviewRevision &&
      JSON.stringify(record.sources) === JSON.stringify(next.sources)
    if (same) continue
    const at = now()
    try {
      await store.put(
        {
          ...record,
          ...next,
          updated: at,
          history: [
            ...record.history,
            {
              id: randomUUID(),
              at,
              actor: 'human',
              kind: 'updated',
              summary:
                record.state === next.state
                  ? 'Its overview changed in your notebook.'
                  : `Its folder moved to ${project.status} in your notebook.`,
            },
          ],
        },
        record.revision,
      )
    } catch (error) {
      // Another change landed first. The next pass reads it and tries again.
      if (!(error instanceof WorkstreamError) || error.status !== 409) throw error
    }
  }
  return problems
}
