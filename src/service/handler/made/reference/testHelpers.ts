import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import * as path from 'node:path'
import sharp from 'sharp'
import type { Drawing, Painter } from '#lib/made/reference/painter.ts'
import { filesOf } from '#lib/made/reference/sources.ts'
import type { ReferenceView } from '#lib/made/reference/view.ts'
import { createTestHttpApp } from '../../httpTestHelpers.ts'
import type { MadeThing } from '../createMadeHost.ts'
import { createReferenceHost, type ReferenceHostOptions } from './createReferenceHost.ts'

export const DECK = 'https://docs.google.com/presentation/d/atlas-weekly-deck-0001/edit'

/** A picture a browser can load, in the shape and color a test asks for. */
export function pagePicture(width: number, height: number, color: string): Promise<Buffer> {
  return sharp({ create: { width, height, channels: 3, background: color } })
    .png()
    .toBuffer()
}

/** Three wide pages for anything in Google, two tall ones for a note, and a file's own picture for the rest. */
export const plainPainter = (places: { notebook: string; media: string }): Painter => ({
  remote: ({ source }) => source.kind === 'url',
  version: async () => 'v1',
  async draw({ source }, dir): Promise<Drawing> {
    const sizes: [number, number, string][] =
      source.kind === 'url'
        ? [
            [1600, 900, '#2f6f62'],
            [1600, 900, '#7aa89b'],
            [1600, 900, '#c9ddd6'],
          ]
        : source.kind === 'note'
          ? [
              [850, 1100, '#f4f4f2'],
              [850, 1100, '#e6e6e2'],
            ]
          : filesOf(source, places).map(() => [1200, 800, '#8a8f98'] as [number, number, string])
    const pages = await Promise.all(
      sizes.map(async ([width, height, color], index) => {
        const page = path.join(dir, `${index}.png`)
        await writeFile(page, await pagePicture(width, height, color))
        return page
      }),
    )
    return { pages }
  },
})

/**
 * A made-up notebook, media folder and Sky Made for Reference Files. Sky Made holds a deck in Google,
 * two pictures on the Desktop and a podcast; the notebook holds one note. "Today" is 2026-12-06, and
 * every call to the clock is one second later than the last.
 */
export async function referenceFixture(host: Partial<ReferenceHostOptions> = {}) {
  const root = await mkdtemp(path.join(tmpdir(), 'sky-reference-route-'))
  const config = {
    DIR_BASE: path.join(root, 'notebook'),
    DIR_TIME: path.join(root, 'notebook', 'time'),
    DIR_STATE: path.join(root, 'media', 'state'),
    DIR_FILES: path.join(root, 'media', 'files'),
    DIR_DAY_ATTACHMENTS: path.join(root, 'media', 'attachments'),
    DIR_USER_DATA: path.join(root, 'media'),
  }
  const desktop = path.join(root, 'home', 'Desktop')
  const write = async (file: string, data: string | Uint8Array) => {
    await mkdir(path.dirname(file), { recursive: true })
    await writeFile(file, data)
    return file
  }
  await mkdir(config.DIR_TIME, { recursive: true })
  const pictures = await Promise.all(
    ['beach-house-1.png', 'beach-house-2.png'].map(async (name, index) =>
      write(path.join(desktop, name), await pagePicture(300, 200, index ? '#335577' : '#775533')),
    ),
  )
  const note = 'library/travel/Checklist.md'
  await write(
    path.join(config.DIR_BASE, note),
    '---\ncreated: 2026-12-01\n---\n\n# Travel checklist\n\nPack a charger and a raincoat.\n',
  )
  const things: Record<string, MadeThing> = {
    deck: { kind: 'slides', title: 'Atlas weekly update (Google Slides)', url: DECK, files: [] },
    pictures: { kind: 'image', title: 'Beach house', files: pictures },
    podcast: { kind: 'podcast', title: 'Atlas in ten minutes', files: [path.join(desktop, 'atlas.m4a')] },
    gone: { kind: 'pdf', title: 'Atlas one-pager', files: [] },
  }
  const time = { now: 1_000_000 }
  const revealed: string[] = []
  const references = createReferenceHost(config, {
    made: async (id) => things[id] ?? null,
    painter: plainPainter({ notebook: config.DIR_BASE, media: config.DIR_USER_DATA }),
    today: async () => '2026-12-06',
    home: path.join(root, 'home'),
    trashDir: path.join(root, 'trash'),
    clock: () => (time.now += 1000),
    stamp: () => '2026-12-06_084233',
    reveal: async (file) => {
      revealed.push(file)
      return true
    },
    ...host,
  })
  const app = createTestHttpApp([config.DIR_TIME], { referenceFiles: references })
  const api = (route: string) => `http://localhost/made/reference-files/_api${route}`
  const get = (route: string) => app.request(api(route))
  const post = (route: string, body: unknown = {}, headers: Record<string, string> = {}) =>
    app.request(api(route), {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...headers },
      body: JSON.stringify(body),
    })
  const add = (...files: File[]) => {
    const body = new FormData()
    for (const file of files) body.append('files', file)
    return app.request(api('/files'), { method: 'POST', body })
  }
  /** The list once every picture asked for has been drawn. */
  const list = async (): Promise<ReferenceView[]> => {
    for (;;) {
      const { items } = (await (await get('/list')).json()) as { items: ReferenceView[] }
      if (!items.some((item) => item.drawing)) return items
      await new Promise((resolve) => setTimeout(resolve, 10))
    }
  }
  return {
    root,
    config,
    desktop,
    note,
    pictures,
    things,
    time,
    revealed,
    references,
    app,
    get,
    post,
    add,
    list,
    write,
    dispose: () => rm(root, { recursive: true, force: true }),
  }
}
