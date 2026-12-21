import { readFile } from 'node:fs/promises'
import * as path from 'node:path'
import { projectFolders, projectIdentity, projectScope } from '#lib/notebook/projectFolders.ts'
import { readOptional } from '#lib/outbox/files.ts'
import DayDocument from '#shared/models/Day/mod.ts'
import stripHtmlComments from '#shared/models/Markdown/Document/_stripHtmlComments.ts'
import ProjectDocument, { PROJECT_STATUSES } from '#shared/models/Project/mod.ts'
import { notebookDays } from '#shared/nbfs/dayFiles.ts'
import { configured, layoutByPattern } from '#shared/nbfs/layout/mod.ts'
import { PlainDate, PlainDateTime, When } from '#universal/dates/nbdt/mod.ts'
import { normalizeEntityName } from './resolve.ts'

export type ActivityTime = PlainDate | PlainDateTime
export type OpenProject = { ref: string; intent: string; outcome: string; since: string }
export type HistoryIssue = { ref: string; message: string }
type Period = { project: OpenProject; until?: string }
type Transition = { at: string; day: string; kind: 'created' | 'opened' | 'closed' }
type Project = { ref: string; doc: ProjectDocument; open: boolean }
type HistoryConfig = { DIR_TIME: string; DIR_PROJECTS: string; NBFS_LAYOUT?: string }

export function parseActivityTime(value: string): ActivityTime {
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return new PlainDate(value)
  if (!/^\d{4}-\d{2}-\d{2}\s+\d{1,2}:[0-5]\d/.test(value)) throw new Error('Use YYYY-MM-DD or YYYY-MM-DD HH:MM.')
  return When.fromYaml(value).datetime
}

function createdAt(value: unknown): string | undefined {
  if (typeof value !== 'string') return
  try {
    const at = parseActivityTime(value)
    // A creation date alone cannot establish which activities on that day came first.
    return at instanceof PlainDate ? at.addDays(1).ymd + ' 00:00' : at.normalize().toString()
  } catch {
    return undefined
  }
}

function transition(title: string): Transition['kind'] | undefined {
  // Match the whole status before the optional detail. "Created a draft" is ordinary work.
  const label = title.split('|', 1)[0].trim().toLowerCase()
  if (label === 'created') return 'created'
  if (['reopened', 'opened', 'resumed'].includes(label)) return 'opened'
  if (['completed', 'canceled', 'cancelled', 'closed', 'hold', 'paused', 'on hold'].includes(label)) return 'closed'
  return undefined
}

async function readTransitions(config: HistoryConfig, issues: HistoryIssue[]) {
  const events = new Map<string, Transition[] | null>()
  const layout = config.NBFS_LAYOUT ? (layoutByPattern(config.NBFS_LAYOUT) ?? configured) : configured
  for await (const { file, date } of notebookDays(config.DIR_TIME, layout)) {
    const markdown = await readFile(file, 'utf8')
    if (!markdown.includes('> projects/')) continue
    const day = new DayDocument({ day: date, markdown: stripHtmlComments(markdown) })
    for (const { path: ref, title, time } of day.projectRefs) {
      const kind = transition(title)
      if (!kind) continue
      const key = normalizeEntityName(ref)
      const previous = events.get(key)
      if (previous === null) continue
      if (!/:[0-5]\d$/.test(time)) {
        issues.push({ ref, message: 'Invalid transition time on ' + date.ymd + '. Skipping the project.' })
        events.set(key, null)
        continue
      }
      const list = previous ?? []
      const at = new PlainDateTime(time, date).normalize().toString()
      list.push({ kind, at, day: date.ymd })
      events.set(key, list)
    }
  }
  return events
}

function periodsFor({ ref, doc, open }: Project, events: Transition[], issues: HistoryIssue[]): Period[] {
  const report = (message: string) => issues.push({ ref, message })
  const scope = projectScope(stripHtmlComments(doc.markdown))
  const periods: Period[] = []
  events.sort((a, b) => a.at.localeCompare(b.at))
  const creation = events.find((e) => e.kind === 'created')
  if (creation && typeof doc.yaml.created === 'string' && !doc.yaml.created.startsWith(creation.day)) {
    report('Creation dates disagree. Using the timed day entry.')
  }
  let since = creation ? undefined : createdAt(doc.yaml.created)
  if (!creation && !since) report('No reliable creation date. Only explicit openings can be used.')
  for (const event of events) {
    if (event.kind === 'closed') {
      if (since && since < event.at) periods.push({ project: { ref, ...scope, since }, until: event.at })
      else report('No matching opening for the closure at ' + event.at)
      since = undefined
    } else {
      if (since) report('Missing closure before ' + event.at + '. Skipping the uncertain interval.')
      since = event.at
    }
  }
  if (since && open) periods.push({ project: { ref, ...scope, since } })
  if (since && !open) report('Missing closure or pause time. Skipping the last interval.')
  if (!since && open && events.length) report('Open folder with no recorded reopening. Skipping the gap.')
  if (!scope.intent || !scope.outcome) report('Incomplete project purpose or definition of success.')
  return periods
}

/** One read-only snapshot for a whole evaluation. Only completed intervals and verified open tails are usable. */
export class ProjectHistory {
  private constructor(
    private readonly periods: Period[],
    readonly issues: readonly HistoryIssue[],
  ) {}

  static async load(config: HistoryConfig): Promise<ProjectHistory> {
    const issues: HistoryIssue[] = []
    const events = await readTransitions(config, issues)
    const projects = new Map<string, Project | null>()
    for (const status of PROJECT_STATUSES) {
      const byYear = status === 'completed' || status === 'canceled'
      for (const folder of await projectFolders(path.join(config.DIR_PROJECTS, status), byYear)) {
        const text = await readOptional(path.join(folder, '_project', 'overview.md'))
        const doc = text === undefined ? undefined : ProjectDocument.fromMarkdown(text)
        const identity = doc && projectIdentity(doc, status)
        if (!doc || !identity) {
          issues.push({
            ref: 'projects/' + path.basename(folder),
            message: 'A valid overview with a name is required to resolve this project.',
          })
          continue
        }
        const { ref } = identity
        const key = normalizeEntityName(ref)
        if (projects.has(key)) {
          issues.push({ ref, message: 'Ambiguous project name across folders. Skipping all matches.' })
          projects.set(key, null)
          continue
        }
        const open = identity.projectStatus === 'open'
        if (status === 'open' && !open) issues.push({ ref, message: 'The open folder and overview status disagree.' })
        projects.set(key, { ref, doc, open })
      }
    }
    const periods: Period[] = []
    for (const [key, project] of projects) {
      const transitions = events.get(key)
      if (project && transitions !== null) periods.push(...periodsFor(project, transitions ?? [], issues))
    }
    return new ProjectHistory(periods, issues)
  }

  /** Start inclusive, end exclusive. With only a date, require coverage of the whole day. */
  openProjectsAt(at: ActivityTime): OpenProject[] {
    const first = at instanceof PlainDate ? at.ymd + ' 00:00' : at.normalize().toString()
    const last = at instanceof PlainDate ? at.ymd + ' 23:59' : first
    return this.periods
      .filter(({ project, until }) => project.since <= first && (!until || last < until))
      .map(({ project }) => project)
  }
}
