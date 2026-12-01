import { randomUUID } from 'node:crypto'
import * as path from 'node:path'
import { readOptional } from '#lib/outbox/files.ts'
import ProjectDocument, { type ProjectStatus } from '#shared/models/Project/mod.ts'
import openProjectNames from '#shared/nbfs/openProjectNames.ts'
import { PROJECT_OVERVIEW_SOURCE } from './projectOverview.ts'
import { type WorkstreamStore, workstreamNow } from './store.ts'
import { Id, WorkstreamError, type Workstream, type WorkstreamRecord } from './types.ts'

/** A project as its folder in the notebook defines it. */
export type NotebookProject = {
  /** The folder's name. It is the name every `projects/<name>` reference in the notebook uses. */
  name: string
  status: ProjectStatus
  /** Its folder, relative to the notebook. */
  folder: string
  /** Its overview, relative to the notebook, when it has one. A folder alone is already a project. */
  overview: string | null
  intent: string
  outcome: string
}

export type ProjectSyncProblem = { path: string; message: string }

/** The folder a project sits in is its status; the page shows the matching state. */
const STATE: Record<ProjectStatus, Workstream['state']> = {
  open: 'active',
  hold: 'paused',
  whiteboard: 'proposed',
  completed: 'completed',
  canceled: 'canceled',
}
/** Where the same name appears twice, the folder still being worked on is the project. */
const LIVE: ProjectStatus[] = ['open', 'hold', 'whiteboard']
const CLOSED: ProjectStatus[] = ['completed', 'canceled']
const PROSE_LIMIT = 6000

/** The prose under the first second-level heading that matches. */
function section(markdown: string, heading: RegExp): string {
  const lines = markdown.split('\n')
  const start = lines.findIndex((line) => /^##\s+/.test(line) && heading.test(line))
  if (start < 0) return ''
  const rest = lines.slice(start + 1)
  const end = rest.findIndex((line) => /^#{1,2}\s+/.test(line))
  return (end < 0 ? rest : rest.slice(0, end)).join('\n').trim().slice(0, PROSE_LIMIT)
}

type Parsed = { text: string; intent: string; outcome: string; problem?: string }
/** The page asks every few seconds. An overview is parsed again only when its text changes. */
const parsed = new Map<string, Parsed>()

function parse(file: string, text: string): Parsed {
  const known = parsed.get(file)
  if (known?.text === text) return known
  const doc = ProjectDocument.fromMarkdown(text)
  const next: Parsed = doc.yamlError
    ? { text, intent: '', outcome: '', problem: 'This project’s overview has invalid YAML frontmatter.' }
    : { text, intent: section(doc.markdown, /what is the project/i), outcome: section(doc.markdown, /\bdone\b/i) }
  parsed.set(file, next)
  return next
}

/**
 * Project folders in one status folder. The rule is the one project completion already follows
 * (service/handler/explorer/docs): a visible folder directly inside is a project, named by the folder, with or
 * without an overview. Closed projects are filed by year, so a year folder there holds projects.
 */
async function projectFolders(statusDir: string, byYear: boolean): Promise<string[]> {
  const folders: string[] = []
  for (const name of (await openProjectNames(statusDir)).sort()) {
    const folder = path.join(statusDir, name)
    if (byYear && /^\d{4}$/.test(name))
      folders.push(...(await openProjectNames(folder)).sort().map((project) => path.join(folder, project)))
    else folders.push(folder)
  }
  return folders
}

/** Read the projects in the given status folders. An overview that cannot be parsed is reported, never guessed at. */
export async function readNotebookProjects(
  projectsDir: string,
  notebookRoot: string,
  statuses: ProjectStatus[],
): Promise<{ projects: NotebookProject[]; problems: ProjectSyncProblem[] }> {
  const projects: NotebookProject[] = []
  const problems: ProjectSyncProblem[] = []
  for (const status of statuses) {
    for (const folder of await projectFolders(path.join(projectsDir, status), CLOSED.includes(status))) {
      const name = path.basename(folder)
      if (projects.some((project) => project.name === name)) continue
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
        intent: result.intent,
        outcome: result.outcome,
      })
    }
  }
  return { projects, problems }
}

/** The overview is the one source a project's folder contributes; it comes and goes with the file. */
function withOverview(sources: Workstream['sources'], project: NotebookProject): Workstream['sources'] {
  const others = sources.filter((source) => source.id !== PROJECT_OVERVIEW_SOURCE)
  return project.overview
    ? [{ id: PROJECT_OVERVIEW_SOURCE, path: project.overview, label: 'Project overview', sensitive: true }, ...others]
    : others
}

/** What the folder says, in the record's terms. */
function fromFolder(record: Pick<WorkstreamRecord, 'sources'>, project: NotebookProject) {
  return {
    title: project.name,
    intent: project.intent,
    outcome: project.outcome,
    state: STATE[project.status],
    projectFolder: project.folder,
    sources: withOverview(record.sources, project),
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
  const live = await readNotebookProjects(projectsDir, store.notebookRoot, LIVE)
  const problems = [...live.problems]
  const byName = new Map(live.projects.map((project) => [project.name, project]))
  const records = (await store.list()).filter((record) => record.project)
  // Closed folders hold years of history. Read them only to find a project the page already knows.
  if (records.some((record) => !byName.has(record.project!))) {
    const closed = await readNotebookProjects(projectsDir, store.notebookRoot, CLOSED)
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
          ...fromFolder({ sources: [] }, project),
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
