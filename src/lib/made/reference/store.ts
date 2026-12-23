import { readdir, readFile } from 'node:fs/promises'
import * as path from 'node:path'
import { z } from 'zod'
import { imageCreationStamp } from '#lib/notebook/imageName.ts'
import { atomicWrite } from '#lib/outbox/files.ts'
import { epochMillisecondsNow } from '#universal/dates/nbdt/mod.ts'
import { claimRecord, plainName, shiftRecord } from '../recordFiles.ts'
import { madeDir, madeSlug } from '../store.ts'
import type { ReferenceRecord } from './types.ts'

const StoredRecord = z.object({
  schema: z.literal(1),
  id: z.string(),
  title: z.string(),
  subject: z.string(),
  source: z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('url'), url: z.string() }),
    z.object({ kind: z.literal('note'), path: z.string() }),
    z.object({ kind: z.literal('files'), paths: z.array(z.string()).min(1) }),
  ]),
  copied: z.boolean().optional(),
  made: z.string().optional(),
  kept: z.number(),
  used: z.number().optional(),
})

const missing = (error: unknown): boolean => (error as NodeJS.ErrnoException)?.code === 'ENOENT'

/** Where a record taken off the page waits, so it can be put back. */
const REMOVED = 'removed'

/** Where the records are kept: a folder of their own beside Sky Made's. */
export function referenceDir(stateDir: string): string {
  return path.join(madeDir(stateDir), 'reference-files')
}

/** When it was last kept or used: what orders the row at the top of Sky Made. */
export const lastTouched = (record: Pick<ReferenceRecord, 'kept' | 'used'>): number =>
  Math.max(record.kept, record.used ?? 0)

/**
 * The person's reference files, one JSON record each: `<dir>/<id>.json`. The page writes them, and a
 * chat marks the ones it was given. Every reading is from disk, so the two never disagree.
 */
export class ReferenceStore {
  constructor(
    readonly dir: string,
    /** `YYYY-MM-DD_HHMMSS` in the Mac's own time: the first half of a record's name */
    private readonly stamp: () => string = imageCreationStamp,
    /** Epoch milliseconds */
    private readonly clock: () => number = epochMillisecondsNow,
  ) {}

  add(input: Omit<ReferenceRecord, 'schema' | 'id' | 'kept'>): Promise<ReferenceRecord> {
    const base = `${this.stamp()}_${madeSlug(input.title)}`
    return claimRecord(this.dir, base, (id): ReferenceRecord => ({ schema: 1, id, ...input, kept: this.clock() }))
  }

  /** Every record, the one kept or used last first. A file that is not a record is passed over. */
  async list(): Promise<ReferenceRecord[]> {
    let names: string[]
    try {
      names = (await readdir(this.dir)).filter((name) => name.endsWith('.json'))
    } catch (error) {
      if (missing(error)) return []
      throw error
    }
    const records = await Promise.all(names.map((name) => this.read(name.slice(0, -'.json'.length))))
    return records
      .filter((record) => record !== null)
      .sort((a, b) => lastTouched(b) - lastTouched(a) || b.id.localeCompare(a.id))
  }

  async read(id: string): Promise<ReferenceRecord | null> {
    if (!plainName(id)) return null
    try {
      const parsed = StoredRecord.safeParse(JSON.parse(await readFile(this.file(id), 'utf8')))
      return parsed.success && parsed.data.id === id ? parsed.data : null
    } catch {
      // Gone, half-written or foreign: not a record.
      return null
    }
  }

  /** Change what the person can change, or note that it was used. False when there is no such record. */
  async update(id: string, change: Partial<Pick<ReferenceRecord, 'subject' | 'used'>>): Promise<boolean> {
    const record = await this.read(id)
    if (!record) return false
    await atomicWrite(this.file(id), `${JSON.stringify({ ...record, ...change }, null, 2)}\n`)
    return true
  }

  /** These went out with a message: from now on they come first, in the order they were attached. */
  async use(ids: readonly string[]): Promise<void> {
    const now = this.clock()
    for (const [index, id] of ids.entries()) await this.update(id, { used: now - index })
  }

  /** Take a record off the page. Its file is set aside, not destroyed, so `restore` can put it back. */
  remove(id: string): Promise<boolean> {
    return shiftRecord(id, this.dir, path.join(this.dir, REMOVED))
  }

  restore(id: string): Promise<boolean> {
    return shiftRecord(id, path.join(this.dir, REMOVED), this.dir)
  }

  private file(id: string): string {
    return path.join(this.dir, `${id}.json`)
  }
}
