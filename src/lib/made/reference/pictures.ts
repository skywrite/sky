import { mkdir, mkdtemp, readdir, readFile, rename, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import * as path from 'node:path'
import sharp from 'sharp'
import { z } from 'zod'
import { atomicWrite } from '#lib/jobs/files.ts'
import { runExecutable } from '#lib/sys/mod.ts'
import { epochMillisecondsNow } from '#universal/dates/nbdt/mod.ts'
import { plainName } from '../recordFiles.ts'
import type { Painter } from './painter.ts'
import type { ReferenceRecord } from './types.ts'

/** What a reference file looks like: its pages, drawn once and kept until it changes. */
const PictureSet = z.object({
  /** What the source was at when it was drawn */
  version: z.string(),
  /** Each page's width over its height, in order */
  shapes: z.array(z.number()),
  /** The same for a cover of its own, when it is not the first page */
  cover: z.number().optional(),
  /** When the source was last looked at, in epoch milliseconds */
  checked: z.number(),
})
export type PictureSet = z.infer<typeof PictureSet>

/** The two sizes of a page: one for a wall of them, one to look at. Each is its longer side, in pixels. */
const SIZES = { small: 760, large: 1440 } as const
export type PictureSize = keyof typeof SIZES

/** A file kept outside this Mac is asked about again after this long, when someone looks at the page. */
const LOOK_AGAIN_MS = 3 * 60 * 60_000
/** One that could not be drawn is tried again after this long. */
const TRY_AGAIN_MS = 5 * 60_000

const COVER = { width: 1440, height: 810, gap: 8 }

/** The Mac reads the picture kinds sharp does not, such as an iPhone's HEIC. */
async function readable(file: string): Promise<string> {
  try {
    await sharp(file).metadata()
    return file
  } catch (error) {
    const out = `${file}.jpg`
    if (process.platform !== 'darwin') throw error
    const { success } = await runExecutable('sips', ['-s', 'format', 'jpeg', file, '--out', out])
    if (!success) throw error
    return out
  }
}

/** Four pictures in one frame. One close to the frame's shape fills its place; any other is shown whole. */
async function coverOf(files: string[]): Promise<Buffer> {
  const width = (COVER.width - COVER.gap) / 2
  const height = (COVER.height - COVER.gap) / 2
  const placed = await Promise.all(
    files.map(async (file, index) => {
      const picture = sharp(file).rotate().flatten({ background: '#ffffff' })
      const { width: across = 1, height: down = 1 } = await sharp(file).metadata()
      const near = across / down / (width / height)
      const fit = near > 0.8 && near < 1.25 ? 'cover' : 'contain'
      return {
        input: await picture.resize(width, height, { fit, background: '#ffffff' }).toBuffer(),
        left: (index % 2) * (width + COVER.gap),
        top: Math.floor(index / 2) * (height + COVER.gap),
      }
    }),
  )
  return sharp({ create: { width: COVER.width, height: COVER.height, channels: 3, background: '#ffffff' } })
    .composite(placed)
    .png()
    .toBuffer()
}

/**
 * The pictures of the reference files: Sky's own cache, under `<dir>/<record id>/<version>/`. They are
 * drawn in the background, so the page never waits for them, and one source at a time: a deck being
 * fetched from Google holds up no file on this Mac.
 */
export class ReferencePictures {
  private readonly sets = new Map<string, PictureSet | null>()
  /** Being looked at, or in line for it */
  private readonly waiting = new Set<string>()
  /** Of those, the ones whose pictures are on their way */
  private readonly drawing = new Set<string>()
  /** Why a source could not be drawn, and when to try again */
  private readonly failed = new Map<string, { reason: string; until: number }>()
  private lines: Record<'here' | 'elsewhere', Promise<void>> = {
    here: Promise.resolve(),
    elsewhere: Promise.resolve(),
  }
  private swept = false

  constructor(
    readonly dir: string,
    private readonly painter: Painter,
    /** Epoch milliseconds */
    private readonly clock: () => number = epochMillisecondsNow,
  ) {}

  /** What is known of a file's looks; null while nothing has been drawn. */
  async of(id: string): Promise<PictureSet | null> {
    if (!plainName(id)) return null
    const kept = this.sets.get(id)
    if (kept !== undefined) return kept
    let set: PictureSet | null = null
    try {
      set = PictureSet.parse(JSON.parse(await readFile(path.join(this.dir, id, 'pictures.json'), 'utf8')))
    } catch {
      // Never drawn, or not whole: it is drawn again.
    }
    this.sets.set(id, set)
    return set
  }

  /** Its pictures are on their way: the first ones, or new ones because it has changed. */
  isDrawing(id: string): boolean {
    return this.drawing.has(id)
  }

  /** Why the last try to draw it failed, while that stands. */
  problem(id: string): string | null {
    return this.failed.get(id)?.reason ?? null
  }

  /** One drawn page's file: `page` counts from 1, and 0 is the cover. Null for one there is none of. */
  async file(id: string, version: string, page: number, size: PictureSize): Promise<string | null> {
    const set = await this.of(id)
    if (!set || set.version !== version) return null
    if (page === 0 ? !set.cover : !set.shapes[page - 1]) return null
    return path.join(this.dir, id, version, this.nameOf(page, size))
  }

  /** The drawn pages at full size, in order. */
  async pages(id: string): Promise<string[]> {
    const set = await this.of(id)
    if (!set) return []
    return set.shapes.map((_, index) => path.join(this.dir, id, set.version, this.nameOf(index + 1, 'large')))
  }

  /** Someone is looking at these: draw what was never drawn, and what has changed since. */
  async look(records: readonly ReferenceRecord[]): Promise<void> {
    void this.sweep(records)
    await Promise.all(records.map((record) => this.queue(record)))
  }

  private async queue(record: ReferenceRecord): Promise<void> {
    const { id } = record
    if (this.waiting.has(id)) return
    const failed = this.failed.get(id)
    if (failed && failed.until > this.clock()) return
    this.waiting.add(id)
    if (!(await this.of(id))) this.drawing.add(id)
    const line = this.painter.remote(record) ? 'elsewhere' : 'here'
    this.lines[line] = this.lines[line]
      .then(() => this.bring(record))
      .then(
        () => void this.failed.delete(id),
        (error: unknown) =>
          void this.failed.set(id, {
            reason: error instanceof Error ? error.message : String(error),
            until: this.clock() + TRY_AGAIN_MS,
          }),
      )
      .finally(() => {
        this.waiting.delete(id)
        this.drawing.delete(id)
      })
  }

  /** Everything asked for so far has been drawn. */
  async settled(): Promise<void> {
    await Promise.all([this.lines.here, this.lines.elsewhere])
  }

  private nameOf(page: number, size: PictureSize): string {
    return `${page === 0 ? 'cover' : page}-${size}.jpg`
  }

  private async bring(record: ReferenceRecord): Promise<void> {
    const set = await this.of(record.id)
    const now = this.clock()
    if (set && this.painter.remote(record) && now - set.checked < LOOK_AGAIN_MS) return
    const version = await this.painter.version(record)
    // A source that is gone keeps the pictures it had.
    if (version === null) return
    const home = path.join(this.dir, record.id)
    if (set?.version === version) {
      if (this.painter.remote(record)) await this.keep(record.id, { ...set, checked: now })
      return
    }
    this.drawing.add(record.id)
    const work = await mkdtemp(path.join(tmpdir(), 'sky-reference-'))
    // Drawn beside its final name and moved into place, so a reader never sees half a set.
    const draft = path.join(home, `${version}.drawing`)
    try {
      const drawing = await this.painter.draw(record, work)
      await rm(draft, { recursive: true, force: true })
      await mkdir(draft, { recursive: true })
      const pages = await Promise.all(drawing.pages.map(readable))
      const shapes: number[] = []
      for (const [index, page] of pages.entries()) shapes.push(await this.save(page, draft, index + 1))
      const cover = drawing.cover
        ? await this.save(await coverOf(pages.slice(0, drawing.cover.length)), draft, 0)
        : undefined
      await rm(path.join(home, version), { recursive: true, force: true })
      await rename(draft, path.join(home, version))
      await this.keep(record.id, { version, shapes, ...(cover ? { cover } : {}), checked: now })
      if (set) await rm(path.join(home, set.version), { recursive: true, force: true })
    } finally {
      await rm(draft, { recursive: true, force: true })
      await rm(work, { recursive: true, force: true })
    }
  }

  /** Both sizes of one page. Returns its shape. */
  private async save(from: string | Buffer, dir: string, page: number): Promise<number> {
    let shape = 1
    for (const size of Object.keys(SIZES) as PictureSize[]) {
      const side = SIZES[size]
      const { width, height } = await sharp(from)
        .rotate()
        .flatten({ background: '#ffffff' })
        .resize({ width: side, height: side, fit: 'inside', withoutEnlargement: true })
        .jpeg({ quality: 86 })
        .toFile(path.join(dir, this.nameOf(page, size)))
      shape = width / height
    }
    return Math.round(shape * 1000) / 1000
  }

  private async keep(id: string, set: PictureSet): Promise<void> {
    await atomicWrite(path.join(this.dir, id, 'pictures.json'), `${JSON.stringify(set)}\n`)
    this.sets.set(id, set)
  }

  /** Once, when the first page is opened: the pictures of files that left the page before then. */
  private async sweep(records: readonly ReferenceRecord[]): Promise<void> {
    if (this.swept) return
    this.swept = true
    const kept = new Set(records.map((record) => record.id))
    const names = await readdir(this.dir).catch(() => [])
    for (const name of names) {
      if (!kept.has(name)) await rm(path.join(this.dir, name), { recursive: true, force: true }).catch(() => {})
    }
  }
}
