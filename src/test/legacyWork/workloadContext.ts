import { readdir, stat } from 'node:fs/promises'
import * as path from 'node:path'
import { agentProfile } from '#lib/agents/work/handoff.ts'
import type { AssignmentStore } from '#lib/agents/work/store.ts'
import { hash, readOptional } from '#lib/jobs/files.ts'
import { workstreamFile } from '#lib/workstreams/files.ts'
import type { WorkstreamRecord } from '#lib/workstreams/types.ts'
import DayDocument from '#shared/models/Day/document/mod.ts'
import { activeGoalsDir } from '#shared/models/Goal/paths.ts'
import { availableToLegacyReaders, parseMemoryNote } from '#shared/models/Memory/note.ts'
import { dayFile } from '#shared/nbfs/mod.ts'
import { PlainDate } from '#universal/dates/nbdt/mod.ts'

/** Read only the guest's own notebook. No following links from prose, project briefs or shared documents. */
async function excerpts(store: AssignmentStore, dir: string, limit: number) {
  const names = await workstreamFile(store.notebookRoot, dir)
    .then((file) => readdir(file))
    .catch(() => [])
  const docs: { title: string; text: string }[] = []
  for (const name of names
    .filter((n) => n.endsWith('.md'))
    .sort()
    .reverse()
    .slice(0, limit)) {
    const file = path.join(dir, name)
    const text = await store
      .resolveFile(path.relative(store.notebookRoot, file))
      .then(async (f) => ((await stat(f)).size <= 256_000 ? readOptional(f) : undefined))
      .catch(() => undefined)
    if (text?.trim()) docs.push({ title: name.slice(0, -3), text })
  }
  return docs
}

export async function workloadContext(
  store: AssignmentStore,
  timeDir: string,
  today: string,
  role: string,
  records: WorkstreamRecord[],
) {
  const root = store.notebookRoot
  const day = new PlainDate(today)
  const profile = await agentProfile(store).catch(() => undefined)
  const goalsDir = path.join(root, 'goals')
  const goals = [...(await excerpts(store, activeGoalsDir(goalsDir), 16)), ...(await excerpts(store, goalsDir, 4))]
  const decisions: { status: string; title: string; text: string }[] = []
  for (const date of [day, new PlainDate(today.slice(0, 8) + '01').addDays(-1)]) {
    const [year, month] = date.ymdParts
    for (const status of ['in-force', 'decided']) {
      const docs = await excerpts(store, path.join(root, 'decisions', year, status, month), 4)
      decisions.push(...docs.map((doc) => ({ status, title: doc.title, text: doc.text.slice(0, 600) })))
    }
  }
  const open = records.filter((w) => w.state === 'active').sort((a, b) => a.id.localeCompare(b.id))
  const projects = open.filter((work) => !work.assignment)
  const terms = new Set(
    open
      .map((w) => w.title + ' ' + w.intent.slice(0, 500))
      .join(' ')
      .toLowerCase()
      .match(/[\p{L}\d]{4,}/gu),
  )
  const notes = await excerpts(store, path.join(root, 'ai', 'memory'), 80)
  const memory = notes
    .flatMap(({ title, text }) => {
      try {
        const { entry } = parseMemoryNote(title + '.md', text)
        if (!availableToLegacyReaders(entry)) return []
        const words = new Set((entry.summary + ' ' + entry.body).toLowerCase().match(/[\p{L}\d]{4,}/gu))
        const matches = [...words].filter((word) => terms.has(word)).length
        if (!matches && entry.delivery !== 'core' && entry.kind !== 'preference') return []
        return [{ text: entry.body.slice(0, 600), matches, freshness: entry.freshness ?? '' }]
      } catch {
        return []
      }
    })
    .sort((a, b) => b.matches - a.matches || b.freshness.localeCompare(a.freshness))
    .slice(0, 6)
    .map((m) => m.text)
  const timeFile = (relative: string) =>
    store
      .resolveFile(path.relative(root, path.join(timeDir, relative)))
      .then(readOptional)
      .catch(() => undefined)
  const content = await timeFile(dayFile(day))
  const outstanding = content
    ? DayDocument.fromMarkdown(content)
        .lists.filter(
          (list) => /(commitments|todos|incomplete)$/i.test(list.title) && list.title !== 'Workstream Todos',
        )
        .flatMap((list) => list.items.filter((i) => !DayDocument.isItemDone(i)).map((i) => i.slice(0, 180)))
        .slice(0, 16)
    : []
  return {
    role,
    responsibilities: profile ?? open.find((w) => w.assignment)?.assignment?.profile ?? role,
    goals: goals.map((doc) => ({ title: doc.title, text: doc.text.slice(0, 600) })),
    commitments: (await timeFile('commitments.md'))?.slice(0, 2000) ?? '',
    outstanding,
    decisions: decisions.slice(0, 8),
    projectDecisions: projects
      .flatMap((w) =>
        w.activities.flatMap((a) =>
          a.decisionResolution
            ? [
                {
                  question: a.title.slice(0, 160),
                  choice: a.decisionResolution.choiceLabel.slice(0, 200),
                  at: a.decisionResolution.at,
                },
              ]
            : [],
        ),
      )
      .sort((a, b) => b.at.localeCompare(a.at))
      .slice(0, 8),
    memory,
    projects: projects.slice(0, 40).map((w) => ({
      id: w.id,
      title: w.title,
      due: w.due ?? null,
      outcome: w.outcome.slice(0, 200),
      activities: w.activities
        .filter((a) => !['done', 'canceled'].includes(a.state))
        .slice(0, 4)
        .map((a) => ({
          title: a.title.slice(0, 140),
          state: a.state,
          due: a.due ?? null,
          waitingFor: a.waitingFor.slice(0, 160),
          requires: a.requires.slice(0, 4).map((r) => ({ project: r.workstreamId, result: r.result.slice(0, 100) })),
        })),
    })),
  }
}

export type WorkloadContext = Awaited<ReturnType<typeof workloadContext>>

export function contextVersions(context: WorkloadContext) {
  return Object.fromEntries(Object.entries(context).map(([key, value]) => [key, hash(JSON.stringify(value ?? null))]))
}
