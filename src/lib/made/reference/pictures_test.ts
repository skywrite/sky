import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import * as path from 'node:path'
import sharp from 'sharp'
import { assert, test } from '#test'
import type { Drawing, Painter } from './painter.ts'
import { ReferencePictures } from './pictures.ts'
import type { ReferenceRecord } from './types.ts'

const record = (id: string, url?: string): ReferenceRecord => ({
  schema: 1,
  id,
  title: 'Atlas board deck',
  subject: '',
  source: url ? { kind: 'url', url } : { kind: 'files', paths: ['atlas.pdf'] },
  kept: 1,
})

/** A page of a given size, as something that draws would leave it. */
async function page(dir: string, name: string, width: number, height: number): Promise<string> {
  const file = path.join(dir, name)
  await sharp({ create: { width, height, channels: 3, background: '#336699' } })
    .png()
    .toFile(file)
  return file
}

/** A painter that counts what it is asked, over a source the test can change, take away or break. */
class StandIn implements Painter {
  at: string | null = 'first'
  broken = false
  asked: string[] = []
  sizes: [number, number][] = [
    [1600, 900],
    [1600, 900],
  ]
  cover = false
  remote = (each: ReferenceRecord) => each.source.kind === 'url'
  async version(each: ReferenceRecord) {
    this.asked.push(`version ${each.id}`)
    return this.at
  }
  async draw(each: ReferenceRecord, dir: string): Promise<Drawing> {
    this.asked.push(`draw ${each.id}`)
    if (this.broken) throw new Error('No connected account can open it.')
    const pages = await Promise.all(this.sizes.map(([width, height], n) => page(dir, `${n}.png`, width, height)))
    return { pages, ...(this.cover ? { cover: pages.slice(0, 4) } : {}) }
  }
}

async function withPictures(run: (f: Fixture) => Promise<void>) {
  const root = await mkdtemp(path.join(tmpdir(), 'sky-reference-pictures-'))
  const painter = new StandIn()
  const clock = { now: 1000 }
  const open = () => new ReferencePictures(path.join(root, 'pictures'), painter, () => clock.now)
  try {
    await run({ root, painter, clock, open, pictures: open() })
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}

interface Fixture {
  root: string
  painter: StandIn
  clock: { now: number }
  open: () => ReferencePictures
  pictures: ReferencePictures
}

test('a file is drawn once, in two sizes, and again only when it changes', () =>
  withPictures(async ({ painter, pictures, open }) => {
    await pictures.look([record('atlas')])
    const early = [pictures.isDrawing('atlas'), await pictures.of('atlas')]
    await pictures.settled()
    const set = await pictures.of('atlas')
    const files = await Promise.all(
      [
        [1, 'small'],
        [2, 'large'],
        [3, 'small'],
        [0, 'small'],
      ].map(async ([n, size]) => {
        const file = await pictures.file('atlas', 'first', n as number, size as 'small' | 'large')
        return file && (await sharp(file).metadata()).width
      }),
    )
    assert({
      given: 'a two-page file nobody has looked at before',
      should: 'say it is being drawn, then have both pages in both sizes and no cover of its own',
      actual: [early, set?.shapes, files, pictures.isDrawing('atlas')],
      expected: [[true, null], [1.778, 1.778], [760, 1440, null, null], false],
    })

    const reader = open()
    await reader.look([record('atlas')])
    const quiet = reader.isDrawing('atlas')
    await reader.settled()
    painter.at = 'second'
    painter.sizes = [[900, 1200]]
    await reader.look([record('atlas')])
    await reader.settled()
    assert({
      given: 'a restart, then the file changing to one tall page',
      should: 'draw nothing while it is the same, then replace the old pictures',
      actual: [
        quiet,
        painter.asked,
        (await reader.of('atlas'))?.shapes,
        await reader.file('atlas', 'first', 1, 'small'),
        (await readdir(path.join(reader.dir, 'atlas'))).sort(),
      ],
      expected: [
        false,
        ['version atlas', 'draw atlas', 'version atlas', 'version atlas', 'draw atlas'],
        [0.75],
        null,
        ['pictures.json', 'second'],
      ],
    })
  }))

test('a file kept elsewhere is asked about only now and then', () =>
  withPictures(async ({ painter, clock, pictures }) => {
    const deck = record('deck', 'https://docs.google.com/presentation/d/atlas-deck/edit')
    const look = async () => {
      await pictures.look([deck])
      await pictures.settled()
    }
    await look()
    await look()
    clock.now += 4 * 60 * 60_000
    await look()
    await look()
    assert({
      given: 'four looks at the page, the last two four hours after the first two',
      should: 'ask twice and draw once',
      actual: painter.asked,
      expected: ['version deck', 'draw deck', 'version deck'],
    })
  }))

test('a file that cannot be drawn says why, and is tried again later', () =>
  withPictures(async ({ painter, clock, pictures }) => {
    painter.broken = true
    const look = async () => {
      await pictures.look([record('atlas')])
      await pictures.settled()
    }
    await look()
    const why = pictures.problem('atlas')
    painter.broken = false
    await look()
    const soon = await pictures.of('atlas')
    clock.now += 6 * 60_000
    await look()
    assert({
      given: 'a first try that fails, one right after it, and one some minutes later',
      should: 'keep the reason, leave it be at first, then draw it',
      actual: [why, soon, (await pictures.of('atlas'))?.shapes.length, pictures.problem('atlas')],
      expected: ['No connected account can open it.', null, 2, null],
    })
  }))

test('a file that is gone keeps its pictures, and a set of pictures gets a cover', () =>
  withPictures(async ({ painter, pictures, root }) => {
    painter.sizes = [
      [1600, 900],
      [900, 900],
      [1200, 700],
      [600, 1200],
      [800, 600],
    ]
    painter.cover = true
    await mkdir(path.join(root, 'pictures', 'left-the-page'), { recursive: true })
    await writeFile(path.join(root, 'pictures', 'left-the-page', 'pictures.json'), '{}')
    await pictures.look([record('set')])
    await pictures.settled()
    painter.at = null
    await pictures.look([record('set')])
    await pictures.settled()
    const set = await pictures.of('set')
    const cover = await pictures.file('set', 'first', 0, 'large')
    assert({
      given: 'five loose pictures, then their source gone, beside the pictures of a file no longer kept',
      should: 'show four of them on a wide cover, keep them all, and clear the leftovers away',
      actual: [
        set?.shapes.length,
        set?.cover,
        cover && (await sharp(cover).metadata()).width,
        (await pictures.pages('set')).length,
        await readdir(path.join(root, 'pictures')),
      ],
      expected: [5, 1.778, 1440, 5, ['set']],
    })
  }))
