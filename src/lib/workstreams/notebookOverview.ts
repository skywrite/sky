import * as path from 'node:path'
import { isMap, parseDocument } from 'yaml'
import type { PlanningChange } from '#lib/nbfs/planningChanges.ts'
import { hash, readOptional } from '#lib/outbox/files.ts'
import ProjectDocument, { type ProjectStatus } from '#shared/models/Project/mod.ts'
import type { PlainDate } from '#universal/dates/nbdt/mod.ts'
import { workstreamFile } from './files.ts'
import { PROJECT_OVERVIEW_SOURCE } from './projectOverview.ts'
import { type Workstream, WorkstreamError } from './types.ts'

export const overviewFile = path.join('_project', 'overview.md')

export function overviewSources(sources: Workstream['sources'], overview: string | null) {
  const other = sources.filter((source) => source.id !== PROJECT_OVERVIEW_SOURCE)
  return overview
    ? [{ id: PROJECT_OVERVIEW_SOURCE, path: overview, label: 'Project overview', sensitive: true }, ...other]
    : other
}

function sections(work: Workstream) {
  return [
    ['# ', work.title.replace(/\s+/g, ' ').trim()],
    ['## What is the project?\n\n', work.intent.trim()],
    ['## What does "done" look like?\n\n', work.outcome.trim()],
    [
      '## Goals\n\n',
      (work.goals ?? []).map((g) => `- [${g.done ? 'x' : ' '}] ${g.title.replace(/\s+/g, ' ')}`).join('\n'),
    ],
    ['## Current understanding\n\n', work.understanding.trim()],
  ] as const
}

export function newOverview(
  work: Workstream,
  name: string,
  status: ProjectStatus,
  created: PlainDate | undefined,
  updated: PlainDate,
  reason?: string,
) {
  const parts = sections(work).map(([heading, value]) => (heading + value).trimEnd())
  const first = work.activities.find((a) => a.kind === 'action' && !a.subworkstreamId)
  if (first) parts.push("## What's the first concrete step?\n\n" + first.title)
  const doc = ProjectDocument.create({ name, created: created ?? updated, body: parts.join('\n\n') + '\n' })
  // A pre-existing folder can lack an overview. Its first status change is not its creation date.
  return doc
    .updateYaml({ workstream: work.id, created: created?.ymd, status, updated: updated.ymd, closedReason: reason })
    .toMarkdown()
}

/** Keep YAML comments and the original body, including Markdown reference definitions in their original positions. */
export function updateOverviewHeader(text: string, fields: Record<string, string | undefined>): string {
  const eol = text.includes('\r\n') ? '\r\n' : '\n'
  const match = /^(\uFEFF?---[ \t]*\r?\n)([\s\S]*?)^(?:---|\.\.\.)[ \t]*(?:\r?\n|$)/m.exec(text)
  const front = match?.index === 0 ? match : null
  const yaml = parseDocument(front?.[2] ?? '')
  if (
    (!front && /^\uFEFF?---[ \t]*(?:\r?\n|$)/.test(text)) ||
    yaml.errors.length ||
    (yaml.contents && !isMap(yaml.contents))
  )
    throw new WorkstreamError(
      'Fix the YAML at the top of _project/overview.md and try again. The project has not changed.',
      409,
    )
  for (const [key, value] of Object.entries(fields)) {
    if (value !== undefined) yaml.set(key, value)
    else if (yaml.has(key)) yaml.delete(key)
  }
  const header = yaml.toString({ lineWidth: 0 }).replace(/\r?\n/g, eol)
  if (!front) return '---' + eol + header + '---' + eol + eol + text
  return front[1] + header + text.slice(front[1].length + front[2].length)
}

/** Edit only the sections the builder supplied. An external edit must never be lost to a stale form. */
export async function overviewEdit(
  root: string,
  current: Workstream,
  next: Workstream,
  today: string,
): Promise<PlanningChange | undefined> {
  if (!current.projectFolder || !current.overviewRevision) return
  const beforeSections = sections(current)
  const afterSections = sections(next)
  if (beforeSections.every(([, value], i) => value === afterSections[i][1])) return
  const file = await workstreamFile(root, path.join(root, current.projectFolder, overviewFile))
  const before = await readOptional(file)
  const doc = before && ProjectDocument.fromMarkdown(before)
  if (
    !before ||
    !doc ||
    doc.yamlError ||
    doc.yaml.workstream !== current.id ||
    hash(before) !== current.overviewRevision
  )
    throw new WorkstreamError('The project overview changed. Reload and review the file before saving.', 409)
  const eol = before.includes('\r\n') ? '\r\n' : '\n'
  let body = doc.markdown.replace(/\r\n/g, '\n')
  for (const [i, [heading, old]] of beforeSections.entries()) {
    const value = afterSections[i][1]
    if (old === value) continue
    const original = (heading + old).trimEnd()
    const index = body.indexOf(original)
    if (
      index < 0 ||
      (index !== 0 && body[index - 1] !== '\n') ||
      (index + original.length < body.length && body[index + original.length] !== '\n') ||
      body.indexOf(original, index + 1) !== -1
    )
      throw new WorkstreamError(
        'The project overview has a different layout. Edit the affected section in the overview file.',
        409,
      )
    body = body.slice(0, index) + (heading + value).trimEnd() + body.slice(index + original.length)
  }
  const after = updateOverviewHeader(
    before.slice(0, before.length - doc.markdown.length) + body.replace(/\r?\n/g, eol),
    { updated: today },
  )
  next.overviewRevision = hash(after)
  return { file, before, after }
}
