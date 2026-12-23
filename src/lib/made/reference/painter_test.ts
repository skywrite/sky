import { mkdir, mkdtemp, rm, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import * as path from 'node:path'
import { assert, test } from '#test'
import { createPainter } from './painter.ts'
import { keptPath, type ReferencePlaces } from './sources.ts'
import type { ReferenceRecord, ReferenceSource } from './types.ts'

const record = (source: ReferenceSource): ReferenceRecord => ({
  schema: 1,
  id: 'atlas',
  title: 'Atlas',
  subject: '',
  source,
  kept: 1,
})

/** A notebook and a media folder, and a painter whose tools say what they were asked. */
async function withPainter(
  run: (f: {
    places: ReferencePlaces
    painter: ReturnType<typeof createPainter>
    asked: string[]
    write: (file: string, text: string) => Promise<string>
    draw: (source: ReferenceSource) => Promise<{ pages: string[]; cover: number }>
  }) => Promise<void>,
) {
  const root = await mkdtemp(path.join(tmpdir(), 'sky-reference-painter-'))
  const places = { notebook: path.join(root, 'notebook'), media: path.join(root, 'media') }
  const asked: string[] = []
  const painter = createPainter(places, {
    pdfPages: async (pdf, _dir, most) => {
      asked.push(`pages of ${path.basename(pdf)}, at most ${most}`)
      return [`${pdf}/1.png`, `${pdf}/2.png`]
    },
    quickLook: async (file) => {
      asked.push(`look of ${path.basename(file)}`)
      return [`${file}.png`]
    },
    printNote: async (note, out) => {
      asked.push(`print ${path.basename(note)}`)
      await writeFile(out, 'pdf')
    },
    google: {
      version: async (url) => (url.includes('google') ? '2026-12-01' : null),
      draw: async (url) => [`${url}/1.png`],
    },
  })
  const write = async (file: string, text: string) => {
    const target = path.join(root, file)
    await mkdir(path.dirname(target), { recursive: true })
    await writeFile(target, text)
    return target
  }
  const work = path.join(root, 'work')
  await mkdir(work, { recursive: true })
  try {
    await run({
      places,
      painter,
      asked,
      write,
      draw: async (source) => {
        const drawing = await painter.draw(record(source), work)
        return { pages: drawing.pages.map((page) => path.basename(page)), cover: drawing.cover?.length ?? 0 }
      },
    })
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}

const note = (files: string[], text: string) =>
  ['---', 'created: 2026-12-01', 'attachments:', ...files.map((file) => `  - file: ${file}`), '---', '', text].join(
    '\n',
  )

test('each kind of file is drawn in its own way', () =>
  withPainter(async ({ asked, draw, write, places }) => {
    await write('media/files/reference-files/plan.pdf', 'pdf')
    await write('media/files/reference-files/plan.docx', 'word')
    await write('notebook/library/Plan.md', '# Plan\n')
    const elsewhere = await write('desktop/slide.png', 'png')
    const kept = keptPath(path.join(places.media, 'files/reference-files/plan.pdf'), places)
    assert({
      given: 'a PDF and a Word file in the media folder, a picture outside it, a note, and a deck in Google',
      should: 'draw pages, take the Mac’s own look, show the picture, print the note, and ask Google',
      actual: [
        kept,
        await draw({ kind: 'files', paths: [kept] }),
        await draw({ kind: 'files', paths: ['files/reference-files/plan.docx'] }),
        await draw({ kind: 'files', paths: [keptPath(elsewhere, places), 'files/gone.png'] }),
        await draw({ kind: 'note', path: 'library/Plan.md' }),
        await draw({ kind: 'url', url: 'https://docs.google.com/presentation/d/atlas/edit' }),
        asked,
      ],
      expected: [
        'files/reference-files/plan.pdf',
        { pages: ['1.png', '2.png'], cover: 0 },
        { pages: ['plan.docx.png'], cover: 0 },
        { pages: ['picture-0.png'], cover: 0 },
        { pages: ['1.png', '2.png'], cover: 0 },
        { pages: ['1.png'], cover: 0 },
        ['pages of plan.pdf, at most 15', 'look of plan.docx', 'print Plan.md', 'pages of note.pdf, at most 15'],
      ],
    })
  }))

test('a note that is a set of pictures shows them, wherever its files are kept', () =>
  withPainter(async ({ asked, draw, write }) => {
    const names = ['1.png', '2.png', '3.png', '4.png', '5.png']
    // Frontmatter may name a file from the media folder's files/, or from the note's own folder.
    for (const name of names.slice(0, 3)) await write(`media/files/library/slides/${name}`, 'png')
    await write('media/files/library/slides/4.png', 'png')
    await write('notebook/library/slides/5.png', 'png')
    const files = [...names.slice(0, 3).map((name) => `library/slides/${name}`), '4.png', '5.png']
    await write('notebook/library/slides/Slides.md', note([...files, 'library/slides/guide.pdf'], 'Five slides.'))
    await write('notebook/library/slides/Essay.md', note(files, 'A long read. '.repeat(1000)))
    assert({
      given: 'five attached pictures under a few words, and the same five under an essay',
      should: 'show the pictures with a cover of four for the first, and print the second',
      actual: [
        await draw({ kind: 'note', path: 'library/slides/Slides.md' }),
        await draw({ kind: 'note', path: 'library/slides/Essay.md' }),
        asked,
      ],
      expected: [
        { pages: ['picture-0.png', 'picture-1.png', 'picture-2.png', 'picture-3.png', 'picture-4.png'], cover: 4 },
        { pages: ['1.png', '2.png'], cover: 0 },
        ['print Essay.md', 'pages of note.pdf, at most 15'],
      ],
    })
  }))

test('a version changes when the file does, and there is none once it is gone', () =>
  withPainter(async ({ painter, write }) => {
    const file = await write('media/files/plan.pdf', 'one')
    const source: ReferenceSource = { kind: 'files', paths: ['files/plan.pdf'] }
    const first = await painter.version(record(source))
    const same = await painter.version(record(source))
    await utimes(file, 1, 1)
    const touched = await painter.version(record(source))
    await rm(file)
    const deck = record({ kind: 'url', url: 'https://docs.google.com/presentation/d/atlas/edit' })
    assert({
      given: 'a file read twice, changed, then deleted, and a page Sky cannot look at',
      should: 'name the same version twice, another once it changed, and none in the end',
      actual: [
        first === same,
        first === touched,
        await painter.version(record(source)),
        painter.remote(deck),
        typeof (await painter.version(record({ kind: 'url', url: 'https://www.notion.so/atlas' }))),
      ],
      expected: [true, false, null, true, 'string'],
    })
  }))
