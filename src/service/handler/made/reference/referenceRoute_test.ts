import { readdir, readFile, rm } from 'node:fs/promises'
import * as path from 'node:path'
import sharp from 'sharp'
import { assert, test } from '#test'
import { DECK, referenceFixture } from './testHelpers.ts'

type Fixture = Awaited<ReturnType<typeof referenceFixture>>

async function withReferences(run: (f: Fixture) => Promise<void>) {
  const f = await referenceFixture()
  try {
    await run(f)
  } finally {
    await f.dispose()
  }
}

const exists = async (file: string) =>
  (await readdir(path.dirname(file)).catch((): string[] => [])).includes(path.basename(file))

test('a made thing and a note are kept where they are, once each', () =>
  withReferences(async (f) => {
    const deck = (await (await f.post('/keep', { made: 'deck' })).json()) as { id: string; undo: string | null }
    const again = (await (await f.post('/keep', { made: 'deck' })).json()) as { id: string; undo: string | null }
    await f.post('/keep', { note: f.note })
    const refusals = await Promise.all(
      [
        { made: 'podcast' },
        { made: 'gone' },
        { made: 'missing' },
        { note: '../outside.md' },
        { note: 'library' },
        {},
      ].map(async (what) => (await f.post('/keep', what)).status),
    )
    const items = await f.list()
    assert({
      given: 'a deck kept twice, a note, and five things that cannot be kept',
      should: 'list two, the last one kept first, and say no to the rest',
      actual: [
        items.map(({ title, kind, place, made, link }) => [title, kind, place, made, link]),
        again.id === deck.id,
        [typeof deck.undo, again.undo],
        refusals,
        await exists(path.join(f.config.DIR_FILES, 'reference-files')),
      ],
      expected: [
        [
          [
            'Travel checklist',
            'Note',
            'In your notebook, in library/travel.',
            null,
            '/explorer/library/travel/Checklist.md',
          ],
          ['Atlas weekly update', 'Google Slides', 'In Google Slides.', 'deck', DECK],
        ],
        true,
        ['string', null],
        [409, 409, 409, 409, 409, 400],
        false,
      ],
    })

    const undone = await f.post(`/undo/${deck.undo}`)
    assert({
      given: 'the first keep taken back',
      should: 'leave the note alone on the page',
      actual: [undone.status, (await f.list()).map((item) => item.title), (await f.post(`/undo/${deck.undo}`)).status],
      expected: [200, ['Travel checklist'], 404],
    })
  }))

test('pages are drawn and served, and a picture’s address is good for ever', () =>
  withReferences(async (f) => {
    await f.post('/keep', { made: 'deck' })
    const [deck] = await f.list()
    const at = deck!.pictures!.at.replace('/made/reference-files/_api', '')
    const small = await f.get(`${at}/2-small.jpg`)
    const width = (await sharp(Buffer.from(await small.arrayBuffer())).metadata()).width
    const others = await Promise.all(
      ['4-small.jpg', 'cover-small.jpg', '1-huge.jpg', '..%2F..%2Frecord.json'].map(
        async (name) => (await f.get(`${at}/${name}`)).status,
      ),
    )
    assert({
      given: 'a three-page deck, one of its pages, and four pictures there are none of',
      should: 'say its shape, send the page to be kept by the browser, and find nothing for the others',
      actual: [
        deck!.pictures!.shapes,
        deck!.pictures!.cover,
        small.headers.get('content-type'),
        small.headers.get('cache-control'),
        width,
        others,
      ],
      expected: [
        [1.778, 1.778, 1.778],
        null,
        'image/jpeg',
        'private, max-age=31536000, immutable',
        760,
        [404, 404, 404, 404],
      ],
    })
  }))

test('a file from this computer is copied, kept once, and goes to the Trash and back', () =>
  withReferences(async (f) => {
    const plan = new File(['a plan'], '2026-11-02_Atlas-launch_plan.pdf', { type: 'application/pdf' })
    const added = (await (await f.add(plan, new File(['words'], 'Notes for Jane.docx'))).json()) as {
      added: { id: string; title: string }[]
      undo: string
    }
    const twice = (await (await f.add(new File(['a plan'], 'copy of plan.pdf'))).json()) as {
      added: unknown[]
      already: { title: string }[]
      undo: string | null
    }
    const copies = path.join(f.config.DIR_FILES, 'reference-files')
    const [notes, first] = await f.list()
    const opened = await f.get(`/file/${encodeURIComponent(first!.id)}`)
    const saved = await f.get(`/file/${encodeURIComponent(notes!.id)}`)
    assert({
      given: 'a PDF and a Word file added, then the same PDF under another name',
      should: 'copy two files into the media folder, open one in the browser, save the other, and add no third',
      actual: [
        added.added.map((each) => each.title),
        [twice.added.length, twice.already.map((each) => each.title), twice.undo],
        (await readdir(copies)).sort(),
        [first!.place, first!.stays, first!.open.label, notes!.open.label],
        [
          await opened.text(),
          opened.headers.get('content-type'),
          opened.headers.get('content-disposition')?.slice(0, 6),
        ],
        saved.headers.get('content-disposition')?.slice(0, 10),
      ],
      expected: [
        ['Atlas launch plan', 'Notes for Jane'],
        [0, ['Atlas launch plan'], null],
        ['2026-12-06_084233_Atlas-launch-plan.pdf', '2026-12-06_084233_Notes-for-Jane.docx'],
        ['On this Mac.', null, 'Open', 'Download'],
        ['a plan', 'application/pdf', 'inline'],
        'attachment',
      ],
    })

    const removed = (await (await f.post(`/remove/${encodeURIComponent(first!.id)}`)).json()) as {
      undo: string
      trashed: number
    }
    const away = [(await readdir(copies)).length, await readdir(path.join(f.root, 'trash')), (await f.list()).length]
    const back = (await (await f.post(`/undo/${removed.undo}`)).json()) as { restored: string }
    assert({
      given: 'the PDF removed, then Undo',
      should: 'move its copy to the Trash and put both back',
      actual: [
        removed.trashed,
        away,
        back.restored,
        (await f.list()).length,
        await readFile(path.join(copies, '2026-12-06_084233_Atlas-launch-plan.pdf'), 'utf8'),
      ],
      expected: [1, [1, ['2026-12-06_084233_Atlas-launch-plan.pdf'], 1], 'all', 2, 'a plan'],
    })
    await f.post(`/undo/${added.undo}`)
    assert({
      given: 'adding the two files taken back',
      should: 'leave nothing on the page and nothing in the folder',
      actual: [(await f.list()).length, (await readdir(copies)).length],
      expected: [0, 0],
    })
  }))

test('what was not copied stays where it is when it leaves the page', () =>
  withReferences(async (f) => {
    const { id } = (await (await f.post('/keep', { made: 'pictures' })).json()) as { id: string }
    const [kept] = await f.list()
    const second = await f.get(`/file/${encodeURIComponent(id)}?n=1`)
    const third = await f.get(`/file/${encodeURIComponent(id)}?n=2`)
    await f.post(`/reveal/${encodeURIComponent(id)}`)
    const reused = [...(await f.references.files())]
    const removed = (await (await f.post(`/remove/${encodeURIComponent(id)}`)).json()) as { trashed: number }
    assert({
      given: 'two pictures from the Desktop kept, the second opened, both shown in the Finder, then removed',
      should: 'open each from the Desktop and leave them there',
      actual: [
        [kept!.kind, kept!.place, kept!.stays, kept!.pictures?.shapes.length, kept!.open.each],
        [
          Buffer.from(await second.arrayBuffer()).equals(await readFile(f.pictures[1]!)),
          second.headers.get('content-type'),
          third.status,
        ],
        f.revealed.map((file) => path.basename(file)),
        reused.length,
        removed.trashed,
        await exists(f.pictures[0]!),
        (await f.post(`/remove/${encodeURIComponent(id)}`)).status,
      ],
      expected: [
        ['2 pictures', 'On the Desktop.', 'on the Desktop', 2, true],
        [true, 'image/png', 404],
        ['beach-house-1.png'],
        2,
        0,
        true,
        404,
      ],
    })
  }))

test('a subject is guessed from the title, and can be changed', () =>
  withReferences(async (f) => {
    const { id } = (await (await f.post('/keep', { made: 'deck' })).json()) as { id: string }
    await f.post(`/subject/${encodeURIComponent(id)}`, { subject: '  Atlas  board ' })
    await f.add(new File(['one'], 'Atlas one-pager.pdf'), new File(['two'], 'Beach house.pdf'))
    const subjects = (await f.list()).map((item) => [item.title, item.subject])
    await f.post(`/subject/${encodeURIComponent(id)}`, { subject: 'New' })
    assert({
      given: 'a deck filed under a subject, a file that names it and one that does not, then the deck set back to New',
      should: 'file the first with the deck, leave the second without a subject, and clear the deck’s',
      actual: [
        subjects,
        (await f.list()).find((item) => item.id === id)?.subject,
        (await f.post('/subject/missing', { subject: 'Atlas' })).status,
        (await f.post(`/subject/${encodeURIComponent(id)}`, {})).status,
      ],
      expected: [
        [
          ['Beach house', ''],
          ['Atlas one pager', 'Atlas board'],
          ['Atlas weekly update', 'Atlas board'],
        ],
        '',
        404,
        400,
      ],
    })
  }))

test('another site cannot change anything, and a file that is gone says so', () =>
  withReferences(async (f) => {
    await f.post('/keep', { note: f.note })
    const [note] = await f.list()
    const foreign = await f.post(`/remove/${encodeURIComponent(note!.id)}`, {}, { 'sec-fetch-site': 'cross-site' })
    await rm(path.join(f.config.DIR_BASE, f.note))
    const [gone] = await f.list()
    const page = await f.app.request('http://localhost/made/reference-files?ref=x')
    assert({
      given: 'a request from another site, then the note deleted, then the page itself opened',
      should: 'refuse the first, say the note is gone but keep its pictures, and name the page in its title',
      actual: [
        foreign.status,
        gone!.problem,
        gone!.usable,
        gone!.pictures?.shapes.length,
        /<title>([^<]*)/.exec(await page.text())?.[1],
        (await f.add(new File([], 'empty.pdf'))).status,
      ],
      expected: [
        403,
        'This note has been moved or deleted, so Sky cannot start from it.',
        false,
        2,
        'sky · Reference Files',
        400,
      ],
    })
  }))
