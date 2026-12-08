import { mkdir, readdir, readFile, stat, writeFile } from 'node:fs/promises'
import * as path from 'node:path'
import { z } from 'zod'
import { imageCreationStamp } from '#lib/notebook/imageName.ts'
import { slugify } from '#lib/string/mod.ts'
import type { MadeRecord } from './types.ts'

const Source = z.object({ label: z.string(), url: z.string().optional() })

const StoredRecord = z.object({
  schema: z.literal(1),
  id: z.string(),
  kind: z.enum(['document', 'spreadsheet', 'slides', 'pdf', 'image', 'podcast', 'page', 'file']),
  title: z.string(),
  action: z.enum(['created', 'updated']),
  created: z.string().regex(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/),
  at: z.number(),
  ask: z.string().optional(),
  thread: z.string().optional(),
  call: z.string().optional(),
  paths: z.array(z.string()).optional(),
  url: z.string().optional(),
  note: z.string().optional(),
  from: z.array(Source).optional(),
  detail: z.string().optional(),
  seconds: z.number().optional(),
  parts: z.array(z.object({ title: z.string(), start: z.number() })).optional(),
  tool: z.string(),
})

const missing = (error: unknown): boolean => (error as NodeJS.ErrnoException)?.code === 'ENOENT'

/** Where the records are kept under Sky's state: the chat writes them there and the page reads them. */
export function madeDir(stateDir: string): string {
  return path.join(stateDir, 'made')
}

/** `Atlas-Board-One-Pager`: the title as the readable half of a record's name. */
export function madeSlug(title: string): string {
  return (
    slugify(title, { preserveCase: true, suggestedWords: 7 })
      .slice(0, 90)
      .replace(/^-+|-+$/g, '') || 'Made'
  )
}

/**
 * The records of what Sky has made, one JSON file each under Sky's state: `<dir>/<id>.json`.
 * The chat service writes them as tools finish; the page reads them. Records are added, never
 * rewritten, so a reader needs no lock.
 */
export class MadeStore {
  private cached: { stamp: string; records: MadeRecord[] } | null = null

  constructor(
    readonly dir: string,
    /** `YYYY-MM-DD_HHMMSS` in the Mac's own time: the first half of a record's name */
    private readonly stamp: () => string = imageCreationStamp,
  ) {}

  /**
   * Keep a new record under a name no other record has, whatever the letters' case: the folder can
   * be copied to a disk that tells `Atlas` from `atlas` or to one that does not. The name is claimed
   * by creating the file, so two makes in one second each get their own.
   */
  async add(input: Omit<MadeRecord, 'schema' | 'id'>): Promise<MadeRecord> {
    await mkdir(this.dir, { recursive: true })
    const taken = new Set((await readdir(this.dir)).map((name) => name.toLowerCase()))
    const base = `${this.stamp()}_${madeSlug(input.title)}`
    for (let suffix = 1; ; suffix++) {
      const id = suffix === 1 ? base : `${base}-${suffix}`
      if (taken.has(`${id}.json`.toLowerCase())) continue
      const record: MadeRecord = { schema: 1, id, ...input }
      try {
        await writeFile(path.join(this.dir, `${id}.json`), `${JSON.stringify(record, null, 2)}\n`, { flag: 'wx' })
        this.cached = null
        return record
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
      }
    }
  }

  /** Every record, in no promised order. A file that is not a record is passed over. */
  async list(): Promise<MadeRecord[]> {
    let names: string[]
    let stamp: string
    try {
      // Adding a file moves the folder's own modified time, so a reader in another part of the
      // service sees a record the chat just wrote.
      stamp = String((await stat(this.dir)).mtimeMs)
      if (this.cached?.stamp === stamp) return this.cached.records
      names = (await readdir(this.dir)).filter((name) => name.endsWith('.json'))
    } catch (error) {
      if (missing(error)) return []
      throw error
    }
    const records: MadeRecord[] = []
    for (const name of names) {
      try {
        const parsed = StoredRecord.safeParse(JSON.parse(await readFile(path.join(this.dir, name), 'utf8')))
        if (parsed.success && `${parsed.data.id}.json` === name) records.push(parsed.data)
      } catch {
        // A half-written or foreign file is not a record.
      }
    }
    this.cached = { stamp, records }
    return records
  }
}
