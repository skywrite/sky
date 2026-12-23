import { assert, test } from '#test'
import type { ReferenceRecord } from './types.ts'
import { linkOf, type ReferenceFacts, referenceView, sourceOfLink } from './view.ts'

const facts = (over: Partial<ReferenceFacts> = {}): ReferenceFacts => ({
  places: {
    notebook: '/Users/jane/Sky',
    media: '/Users/jane/Sky-Data',
    home: '/Users/jane',
    attachments: '/Users/jane/Sky-Data/attachments',
    today: '2026-12-06',
  },
  present: () => true,
  pictures: () => null,
  drawing: () => false,
  failure: () => null,
  ...over,
})

const record = (source: ReferenceRecord['source'], over: Partial<ReferenceRecord> = {}): ReferenceRecord => ({
  schema: 1,
  id: '2026-12-06_084233_Atlas',
  title: 'Atlas',
  subject: 'Board',
  source,
  kept: 5,
  ...over,
})

test('a reference file says what it is, where it is and how to open it', () => {
  const said = (source: ReferenceRecord['source'], over: Partial<ReferenceRecord> = {}) => {
    const { kind, open, place, stays, link } = referenceView(record(source, over), facts())
    return [kind, open.label, open.how, place, stays, link]
  }
  const api = '/made/reference-files/_api/file/2026-12-06_084233_Atlas'
  assert({
    given: 'a deck in Google, a Notion page, a note, pictures on and under the Desktop, a day’s PDF and a copied file',
    should: 'name each as a person would, with where it stays when it leaves the page',
    actual: [
      said({ kind: 'url', url: 'https://docs.google.com/presentation/d/atlas/edit' }),
      said({ kind: 'url', url: 'https://www.notion.so/atlas' }),
      said({ kind: 'note', path: 'library/Travel (2026)/Check list.md' }),
      said({ kind: 'files', paths: ['/Users/jane/Desktop/1.png', '/Users/jane/Desktop/2.png'] }),
      said({ kind: 'files', paths: ['/Users/jane/Desktop/Atlas slides/1.png'] }),
      said({ kind: 'files', paths: ['attachments/2026/12/06/sky-made/atlas.pdf'] }),
      said({ kind: 'files', paths: ['files/reference-files/atlas.docx'] }, { copied: true }),
      referenceView(record({ kind: 'files', paths: ['/Users/jane/Desktop/1.png'] }), facts()).open.href,
    ],
    expected: [
      [
        'Google Slides',
        'Open in Google Slides',
        'app',
        'In Google Slides.',
        'in Google Slides',
        'https://docs.google.com/presentation/d/atlas/edit',
      ],
      ['Notion page', 'Open in Notion', 'app', 'In Notion.', 'in Notion', 'https://www.notion.so/atlas'],
      [
        'Note',
        'Open the note',
        'note',
        'In your notebook, in library/Travel (2026).',
        'in your notebook, in library/Travel (2026)',
        '/explorer/library/Travel%20%282026%29/Check%20list.md',
      ],
      ['2 pictures', 'Open', 'page', 'On the Desktop.', 'on the Desktop', null],
      ['Picture', 'Open', 'page', 'On the Desktop, in Atlas slides.', 'on the Desktop, in Atlas slides', null],
      ['PDF', 'Open', 'page', "In today's files.", "in today's files", null],
      ['Word document', 'Download', 'file', 'On this Mac.', null, null],
      api,
    ],
  })
})

test('a file that is gone cannot be started from, and keeps the pictures it had', () => {
  const set = { version: 'v1', shapes: [1.778, 1.778], cover: 1.778, checked: 1 }
  const gone = referenceView(
    record({ kind: 'note', path: 'library/Plan.md' }),
    facts({ present: () => false, pictures: () => set }),
  )
  const half = referenceView(
    record({ kind: 'files', paths: ['/Users/jane/1.png', '/Users/jane/2.png'] }),
    facts({ present: (file) => file.endsWith('2.png') }),
  )
  const unseen = referenceView(
    record({ kind: 'url', url: 'https://docs.google.com/document/d/atlas/edit' }),
    facts({ failure: () => 'The file is not in any connected Google account.' }),
  )
  assert({
    given: 'a note that was moved, a pair of pictures with one left, and a document Google would not show',
    should: 'say what is wrong, and leave whatever can still be used usable',
    actual: [
      [gone.problem, gone.usable, gone.pictures],
      [half.problem, half.usable],
      [unseen.problem, unseen.usable, unseen.pictures],
    ],
    expected: [
      [
        'This note has been moved or deleted, so Sky cannot start from it.',
        false,
        {
          at: '/made/reference-files/_api/pictures/2026-12-06_084233_Atlas/v1',
          shapes: [1.778, 1.778],
          cover: 1.778,
        },
      ],
      [null, true],
      ['Sky has no picture of it. The file is not in any connected Google account.', true, null],
    ],
  })
})

test('a message sent again finds what its link points at, and never leaves the notebook', () => {
  const note = { kind: 'note', path: 'library/travel/Checklist (v2).md' } as const
  const deck = { kind: 'url', url: 'https://docs.google.com/presentation/d/abc123/edit' } as const
  assert({
    given: 'the links of a note and a deck, then a way out of the notebook, another kind of file and a broken link',
    should: 'find the note and the deck, and nothing for the rest',
    actual: [
      sourceOfLink(linkOf(note)!),
      sourceOfLink(linkOf(deck)!),
      sourceOfLink('/explorer/../secrets.md'),
      sourceOfLink('/explorer/..%2F..%2Fsecrets.md'),
      sourceOfLink('/explorer/%2Fetc%2Fsecrets.md'),
      sourceOfLink('/explorer/library/key.pem'),
      sourceOfLink('/explorer/%E0%A4%A.md'),
    ],
    expected: [note, deck, null, null, null, null, null],
  })
})
