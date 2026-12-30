import { join } from 'node:path'
import { atomicWrite, hash } from '#lib/outbox/files.ts'
import { type AppsStore, SkyAppRecord } from '#lib/views/apps.ts'

// The live builder has no snapshot writer. Seed the former on-disk format for migration tests only.
export async function archivedAgentApp(
  apps: AppsStore,
  input: Omit<SkyAppRecord, 'updatedAt' | 'createdAt' | 'revision' | 'work'>,
  work?: SkyAppRecord['work'],
) {
  const stamp = '2030-01-01 12:00'
  const record = SkyAppRecord.parse({
    ...input,
    work,
    createdAt: stamp,
    updatedAt: stamp,
    revision: hash(JSON.stringify([input, work])),
  })
  await atomicWrite(join(apps.dir, record.slug + '.json'), JSON.stringify(record))
  return record
}
