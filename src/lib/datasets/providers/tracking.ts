import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { currentMoment } from '#commands/all/track/lib/moment.ts'
import { hash } from '#lib/outbox/files.ts'
import { TrackingStore } from '#lib/tracking/store.ts'
import type { Tracker } from '#lib/tracking/types.ts'
import { columnsSchema, type Column } from '../protocol.ts'
import { DatasetError, stale } from '../query.ts'
import type { Definition, Roots, Source } from './source.ts'

export function trackingStore(roots: Roots) {
  const root = roots.DIR_BASE,
    timeDir = join(root, 'time')
  return new TrackingStore(
    {
      root,
      timeDir,
      trackingDir: join(root, 'tracking'),
      dataTrackingDir: join(root, 'data/tracking'),
      stateDir: join(roots.DIR_USER_DATA, 'tracking'),
    },
    () => currentMoment(timeDir),
  )
}
export function trackingDefinition(tracker: Pick<Tracker, 'name' | 'title' | 'question' | 'columns'>): Definition {
  const columns: Column[] = [
    { name: 'date', type: 'date' },
    ...tracker.columns.map(
      (c): Column => ({
        name: c.name,
        type: ['number', 'duration', 'range'].includes(c.type) ? 'number' : 'text',
        ...(c.unit && { unit: c.unit }),
      }),
    ),
  ]
  // The tracker slug is its canonical identity across yearly files and archive moves.
  return {
    id: 'tracking-' + hash(tracker.name).slice(0, 32),
    name: tracker.title,
    description: tracker.question,
    locator: tracker.name,
    provider: 'tracking',
    storage: 'data',
    columns,
  }
}
export async function openTracking(store: TrackingStore, name: string): Promise<Source> {
  const { tracker, entries, warnings } = await store.history(name)
  const columns = columnsSchema.parse(trackingDefinition(tracker).columns)
  const rows = entries.map((entry) => ({
    key: entry.id,
    values: Object.fromEntries(
      columns.map((c) => {
        const v = c.name === 'date' ? entry.date : entry.values[c.name]
        if (v == null || v === '') return [c.name, null]
        if (c.type === 'number' && !Number.isFinite(Number(v))) {
          if (!warnings.length) warnings.push('Some numeric observations are invalid. Check Tracking before editing.')
          return [c.name, null]
        }
        return [c.name, c.type === 'number' ? Number(v) : v]
      }),
    ),
  }))
  const revision = hash(JSON.stringify([tracker.revision, rows]))
  return {
    columns,
    rows,
    revision,
    warnings,
    async apply(change) {
      if (change.op === 'schema') throw new DatasetError('Use Tracking to edit tracker questions and units.')
      const operationId = randomUUID()
      const entry = 'row' in change ? { id: change.row.key, date: String(change.row.values.date) } : undefined
      if (change.op === 'delete') await store.deleteEntry(name, operationId, entry!)
      else {
        const { date, ...fields } = change.values
        if (!date) throw new DatasetError('Include the observation date.')
        const values = Object.fromEntries(Object.entries(fields).map(([k, v]) => [k, String(v ?? '')]))
        await store.saveEntry(name, { operationId, revision: tracker.revision, date, entry, values })
      }
      // Tracking independently verifies the exact files recorded by this receipt before undo.
      const after = await openTracking(store, name)
      return { undo: { kind: 'tracking', receipt: operationId }, revision: after.revision }
    },
    async restore(undo) {
      if (undo.kind !== 'tracking') throw stale()
      await store.undo(undo.receipt)
    },
  }
}
