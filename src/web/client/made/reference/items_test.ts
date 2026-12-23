import { assert, test } from '#test'
import {
  addedLine,
  breakable,
  bySubject,
  coverOf,
  keptFrom,
  pagesOf,
  type ReferenceItem,
  removedLine,
  shapeOf,
  subjectsOf,
} from './items.ts'

function item(title: string, overrides: Partial<ReferenceItem> = {}): ReferenceItem {
  return {
    id: title,
    title,
    subject: '',
    kind: 'Google Slides',
    pictures: { at: `/pictures/${title}/v1`, shapes: [1.778, 1.778], cover: null },
    drawing: false,
    open: { how: 'app', label: 'Open in Google Slides', href: 'https://example.com/deck' },
    place: 'In Google Slides.',
    stays: 'in Google Slides',
    problem: null,
    usable: true,
    link: 'https://example.com/deck',
    made: null,
    kept: 1,
    ...overrides,
  }
}

test('files stand under their subject, and keeping one moves none of the others', () => {
  const list = [
    item('Atlas update', { subject: 'Atlas', kept: 2 }),
    item('Checklist', { subject: 'Travel', kept: 1 }),
    item('Atlas logo', { subject: 'Atlas', kept: 3 }),
  ]
  const shown = (items: ReferenceItem[]) =>
    bySubject(items).map(({ subject, items: group }) => [subject, group.map((each) => each.title)])
  assert({
    given: 'two subjects, then a new file for the later one and one with no subject',
    should: 'keep the subjects in the order they were first used, the last kept first inside, and New on top',
    actual: [
      shown(list),
      shown([...list, item('Atlas map', { subject: 'Atlas', kept: 4 }), item('Beach house', { kept: 5 })]),
      subjectsOf([...list, item('Beach house', { kept: 5 })]),
    ],
    expected: [
      [
        ['Travel', ['Checklist']],
        ['Atlas', ['Atlas logo', 'Atlas update']],
      ],
      [
        ['', ['Beach house']],
        ['Travel', ['Checklist']],
        ['Atlas', ['Atlas map', 'Atlas logo', 'Atlas update']],
      ],
      ['Travel', 'Atlas'],
    ],
  })
})

test('a file is known by its cover, in a shape its name fits under', () => {
  const pictures = item('Photos', { kind: '4 pictures', pictures: { at: '/p', shapes: [1.5, 0.7], cover: 1.778 } })
  const note = item('Plan', { kind: 'Note', pictures: { at: '/n', shapes: [0.707], cover: null } })
  assert({
    given: 'a deck, loose pictures with a cover of their own, a note, and a deck and a note not drawn yet',
    should: 'show the first page or the cover, no narrower than a name needs, and hold a slide’s place for the deck',
    actual: [
      [coverOf(item('Deck'))?.small, pagesOf(item('Deck'))[1]?.large],
      [coverOf(pictures)?.small, pagesOf(pictures)[0]?.small],
      [
        item('Deck'),
        pictures,
        note,
        item('Deck', { pictures: null }),
        item('Plan', { kind: 'Note', pictures: null }),
      ].map(shapeOf),
      coverOf(item('Deck', { pictures: null })),
    ],
    expected: [
      ['/pictures/Deck/v1/1-small.jpg', '/pictures/Deck/v1/2-large.jpg'],
      ['/p/cover-small.jpg', '/p/1-small.jpg'],
      [1.778, 1.778, 0.85, 1.778, 0.85],
      null,
    ],
  })
})

test('a made thing knows it is kept, by its own id or by the address it lives at', () => {
  const kept = [item('Deck', { made: 'made-1' }), item('Sheet', { link: 'https://example.com/sheet' })]
  assert({
    given: 'one kept from Sky Made, one kept by its address, and one never kept',
    should: 'find the first two',
    actual: [
      keptFrom(kept, { id: 'made-1', url: null })?.title,
      keptFrom(kept, { id: 'made-2', url: 'https://example.com/sheet' })?.title,
      keptFrom(kept, { id: 'made-3', url: null })?.title,
    ],
    expected: ['Deck', 'Sheet', undefined],
  })
})

test('a notice says what was added or removed, and where it is now', () => {
  const [plan, map] = [{ title: 'Atlas plan' }, { title: 'Atlas map' }]
  assert({
    given: 'one file added, two added, one of two here already, and all here already',
    should: 'name a single file, count more, and say what was already kept',
    actual: [addedLine([plan], []), addedLine([plan, map], []), addedLine([plan], [map]), addedLine([], [plan, map])],
    expected: [
      'Added “Atlas plan”',
      'Added 2 files',
      'Added “Atlas plan”. “Atlas map” is already in Reference Files.',
      '2 files are already in Reference Files',
    ],
  })
  assert({
    given: 'a copied file, a deck in Google, and a note that is gone, removed; and a long file name',
    should: 'say Trash only for the copy, and let the name break after its underscores',
    actual: [
      removedLine(item('Atlas plan', { stays: null }), 1),
      removedLine(item('Atlas update'), 0),
      removedLine(item('Old note', { stays: 'in your notebook', usable: false }), 0),
      breakable('Atlas_launch.plan').length,
    ],
    expected: [
      'Moved “Atlas plan” to the Trash',
      'Removed “Atlas update”. It is still in Google Slides.',
      'Removed “Old note”',
      'Atlas_launch.plan'.length + 2,
    ],
  })
})
