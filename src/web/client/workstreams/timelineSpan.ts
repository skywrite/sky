import type { Workstream } from '#lib/workstreams/types.ts'

// A project can have work in several weeks even if nobody has scheduled an
// activity bar. Retain only dates actually planned, participated in or resolved.
export function timelineSpan(work: Pick<Workstream, 'start' | 'due' | 'activities'>) {
  const days = new Map<string, Set<string>>()
  function note(day: string | undefined, label: string) {
    if (!day) return
    const entries = days.get(day) ?? new Set<string>()
    entries.add(label)
    days.set(day, entries)
  }
  note(work.start, 'Project start')
  note(work.due, 'Project due')
  for (const a of work.activities) {
    if (a.state === 'canceled' || a.subworkstreamId) continue
    note(a.start, a.title)
    note(a.end, a.title)
    note(a.due, a.title)
    for (const p of a.participation) if (!p.removed) note(p.day, p.title)
    if (a.state === 'done') note(a.resolvedOn, a.title)
  }
  return [...days].sort(([a], [b]) => a.localeCompare(b)).map(([day, titles]) => ({ day, titles: [...titles] }))
}
