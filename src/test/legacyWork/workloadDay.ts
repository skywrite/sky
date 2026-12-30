import * as path from 'node:path'
import { z } from 'zod'
import { draftActivity } from '#lib/agents/work/assignment.ts'
import type { AssignmentStore } from '#lib/agents/work/store.ts'
import { atomicWrite, readOptional, withLock } from '#lib/jobs/files.ts'
import { planWorkstreamDay } from '#lib/workstreams/day.ts'
import { workstreamFile } from '#lib/workstreams/files.ts'
import { Id, type WorkstreamRecord } from '#lib/workstreams/types.ts'
import DayDocument from '#shared/models/Day/document/mod.ts'
import { hasDaySummary } from '#shared/nbfs/daySummary.ts'
import { dayFile } from '#shared/nbfs/mod.ts'
import { PlainDate } from '#universal/dates/nbdt/mod.ts'

const list = 'Most Important'
const receipt = z.object({
  day: z.string(),
  rows: z.array(z.object({ id: Id, raw: z.string() })),
  dismissed: z.array(Id),
})

export type Focus = { work: WorkstreamRecord; reason: string }

export async function carryAssignment(
  store: AssignmentStore,
  timeDir: string,
  today: string,
  now: string,
  work: WorkstreamRecord,
) {
  const task = work.activities.find((a) => a.id === draftActivity)
  if (!task || task.participation.some((p) => p.day === today)) return work
  const file = await workstreamFile(store.notebookRoot, path.join(timeDir, dayFile(new PlainDate(today))))
  if (await hasDaySummary(file)) return work
  return planWorkstreamDay(
    { store, timeDir, now: () => now, actor: 'sky' },
    work.id,
    draftActivity,
    today,
    work.revision,
  )
}

function label(text: string) {
  return text
    .replace(/[\[\]<>\\*_`~]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 140)
}

/** The to-do alone owns the activity checkbox. Focus links open Work and never complete the underlying task.
 * Relinquish a row for the rest of the day if someone edits, checks or removes it. */
export async function projectFocus(store: AssignmentStore, timeDir: string, today: string, priorities: Focus[]) {
  const state = path.join(store.stateDir, 'agent-focus.json')
  const saved = await readOptional(state)
  if (!priorities.length && !saved) return
  const previous = saved ? receipt.parse(JSON.parse(saved)) : undefined
  if (!priorities.length && previous?.day !== today) return
  const file = await workstreamFile(store.notebookRoot, path.join(timeDir, dayFile(new PlainDate(today))))
  await withLock(path.join(store.stateDir, 'day-' + today + '.lock'), async () => {
    if (store.today() !== today || (await hasDaySummary(file))) return
    const original = await readOptional(file)
    if (!original) return
    const doc = DayDocument.fromMarkdown(original)
    const existing = doc.lists.find((l) => l.title === list)?.items ?? []
    const prior = previous?.day === today ? previous : undefined
    const dismissed = new Set(prior?.dismissed)
    let content = original
    for (const row of prior?.rows ?? []) {
      if (!existing.includes(row.raw)) {
        dismissed.add(row.id)
        continue
      }
      const removed = DayDocument.deleteItem(content, list, row.raw)
      if (removed.kind === 'written') content = removed.content
    }
    const rows: { id: string; raw: string }[] = []
    for (const { work, reason } of priorities) {
      if (
        dismissed.has(work.id) ||
        work.activities.find((a) => a.id === draftActivity)?.participation.some((p) => p.day === today && p.removed)
      )
        continue
      const target = '(/agents/_self/work/' + work.id + ')'
      if (content.includes(target)) continue
      const raw = '[' + label(work.title) + ' · ' + label(reason) + ']' + target
      const restored = DayDocument.restoreItem(content, list, raw, Number.MAX_SAFE_INTEGER)
      if (restored.kind === 'written') content = restored.content
      else if (restored.kind === 'missing') {
        const firstList = content.search(/^## /m)
        const at = firstList < 0 ? content.length : firstList
        content = content.slice(0, at).trimEnd() + '\n\n## ' + list + '\n\n- ' + raw + '\n\n' + content.slice(at)
      } else continue
      rows.push({ id: work.id, raw })
      if (rows.length === 3) break
    }
    if (content !== original) {
      if (original !== (await readOptional(file)) || (await hasDaySummary(file))) return
      await atomicWrite(file, content)
    }
    const next = JSON.stringify({ day: today, rows, dismissed: [...dismissed] })
    if (next !== saved) await atomicWrite(state, next)
  })
}
