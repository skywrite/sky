import { stat } from 'node:fs/promises'
import * as path from 'node:path'
import { hash, readOptional } from '#lib/outbox/files.ts'
import { isAssignment } from '#lib/workstreams/assignment.ts'
import { workstreamDayReference } from '#lib/workstreams/day.ts'
import { workstreamFile } from '#lib/workstreams/files.ts'
import type { WorkstreamStore } from '#lib/workstreams/store.ts'
import type { WorkstreamRecord } from '#lib/workstreams/types.ts'
import DayDocument from '#shared/models/Day/document/mod.ts'
import { hasDaySummary } from '#shared/nbfs/daySummary.ts'
import { dayFile } from '#shared/nbfs/mod.ts'
import { PlainDate } from '#universal/dates/nbdt/mod.ts'
import type { SharedSource } from './collectionSources.ts'

// Read the guest's own planning files. Existing work links must never feed
// the resulting assignment back into discovery, even if carried into another list tomorrow.
export async function planningNotes(store: WorkstreamStore, timeDir: string, today: string) {
  const notes = new Map<string, SharedSource>()
  function add(title: string, raw: string) {
    if (
      DayDocument.isItemDone(raw) ||
      /^\[x\]\s/i.test(raw) ||
      workstreamDayReference(raw) ||
      /\]\(\/(?:projects|agents\/_self\/work)\//.test(raw)
    )
      return
    const content = raw.split('\n')[0].trim().slice(0, 600)
    if (!content) return
    const version = hash(content)
    // Carrying a reminder forward or moving it to To-dos preserves its handoff identity.
    const id = 'note-' + hash(content.toLowerCase().replace(/\s+/g, ' ')).slice(0, 24)
    notes.set(id, { id, title, content, version, truncated: false })
  }
  // A broken day file can itself need a repair. Keep independent sources available.
  async function local(name: string, day = false) {
    try {
      const file = await workstreamFile(store.notebookRoot, path.join(timeDir, name))
      const info = await stat(file)
      if (!info.isFile() || info.size > 256_000 || (day && (await hasDaySummary(file)))) return
      return await readOptional(file)
    } catch {
      return
    }
  }
  const text = await local(dayFile(new PlainDate(today)), true)
  if (text) {
    for (const list of DayDocument.fromMarkdown(text).lists) {
      if (
        list.title === 'Workstream Todos' ||
        !/(commitments|todos|incomplete|reminders|most important)$/i.test(list.title)
      )
        continue
      for (const item of list.items) add(list.title, item)
    }
  }
  const standing = await local('commitments.md')
  for (const line of standing?.split('\n') ?? []) {
    const bullet = /^[-*] +(.+)/.exec(line)
    if (bullet) add('Standing commitments', bullet[1])
  }
  return [...notes.values()]
}

/** Context for judging whether a duty is already covered. No project instruction grants new work. */
export function openProjects(records: WorkstreamRecord[]) {
  return records
    .filter((work) => !isAssignment(work) && work.state === 'active')
    .sort((a, b) => a.id.localeCompare(b.id))
    .slice(0, 32)
    .map((work) => ({
      title: work.title,
      outcome: work.outcome.slice(0, 200),
      due: work.due,
      activities: work.activities
        .filter((a) => a.state !== 'done' && a.state !== 'canceled')
        .slice(0, 6)
        .map((a) => ({
          title: a.title.slice(0, 160),
          state: a.state,
          due: a.due,
          waitingFor: a.waitingFor.slice(0, 160),
        })),
    }))
}
