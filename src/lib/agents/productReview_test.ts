import { AssignmentPreview } from '#lib/workstreams/types.ts'
import { assert, test } from '#test'
import { asksForProductChoices, productReview } from './productReview.ts'

const rows = [
  '| Item | Seller shown | Match | Red flags |',
  '|---|---|---|---|',
  '| Oak stand | Example Studio | **Unclear** | Size missing |',
  '| Desk lamp | Atlas (verified) | Likely | Bulb sold separately |',
  '| Blue chair | Sample Store | Unknown | Fabric unknown |',
  '',
  '| File in `samples/` | Visible evidence |',
  '|---|---|',
  '| `one.png` | Example Studio ad |',
  '| `two.jpeg` | Atlas catalog |',
  '| `three.jpg` | No description |',
].join('\n')

test('Work pairs old product reports by evidence and marks a single inferred photo', () => {
  const cards = productReview(rows)
  const changed = productReview(rows.replace('Example Studio ad', 'Atlas').replace('Atlas catalog', 'Oak stand'))
  assert({
    given: 'separate evidence, including an unlabeled file and a reordered report',
    should: 'use unique matches, flag the last inferred match and omit ambiguous guesses',
    actual: [cards?.map((c) => c.photo), cards?.[0].match, cards?.[2].uncertainPhoto, changed?.map((c) => c.photo)],
    expected: [
      ['samples/one.png', 'samples/two.jpeg', 'samples/three.jpg'],
      'Unclear',
      true,
      ['samples/two.jpeg', 'samples/one.png', undefined],
    ],
  })
})

test('A product follow-up can cite photos in bullets and ask a new question', () => {
  const draft = [
    '| Item | Seller | Price and stock |',
    '|---|---|---|',
    '| Green lamp | Example Studio | Unknown |',
    '| Desk chair | Atlas | $45, in stock |',
    '',
    '- **Atlas** (`samples/seat.jpg`) in oak.',
    '- **Green lamp** (`samples/light.png`) on the desk.',
    '',
    '| Item | File |',
    '|---|---|',
    '| Other | `elsewhere.png` |',
    '',
    '- `unrelated.jpg`',
  ].join('\n')
  assert({
    given: 'two products, separate labeled bullets, unrelated files and a question about dimensions',
    should: 'join by evidence without repeating the earlier research decision',
    actual: [
      productReview(draft)?.map((item) => [item.name, item.photo]),
      asksForProductChoices('Which products should I research further?'),
      asksForProductChoices('Which of these would you like to pursue?'),
      asksForProductChoices('What are the measurements for the desk?'),
    ],
    expected: [
      [
        ['Green lamp', 'samples/light.png'],
        ['Desk chair', 'samples/seat.jpg'],
      ],
      true,
      true,
      false,
    ],
  })
})

test('Only a readable product table with a local image name is a card review', () => {
  const table = (path: string) =>
    '| Product | Folder | Photo | Price |\n|---|---|---|---|\n| Desk | `Catalog` | `' + path + '` | $24 |'
  const card = productReview(table('Spring/Desk 1.PNG'))?.[0]
  const invalid = [
    'https://example.org/item.png',
    '/outside.png',
    './one.png',
    '../photo.jpg',
    'notes.md',
    '.private/a.png',
    'one\\two.png',
    'file:///one.png',
    'a//b.png',
  ]
  assert({
    given: 'a direct image reference, ordinary Markdown, two candidate tables, a redline and invalid references',
    should: 'preserve named folders and fall back to the full report without fetching guest content',
    actual: [
      [card?.name, card?.price, card?.photo, card?.folder],
      productReview('![Desk](https://example.org/a.jpg)'),
      productReview(rows + '\n\n' + table('one.jpg')),
      productReview('[-old-]\n\n' + rows),
      invalid.filter((path) => productReview(table(path))),
    ],
    expected: [['Desk', '$24', 'Spring/Desk 1.PNG', 'Catalog'], undefined, undefined, undefined, []],
  })
})

test('A detailed catalog of 150 photos fits an update without losing the final card', () => {
  const report = [
    '| Product | Seller | Price | Photo | Concerns | Recommendation |',
    '|---|---|---|---|---|---|',
    ...Array.from(
      { length: 150 },
      (_, i) =>
        '| Lamp ' +
        i +
        ' | Example | $20 | Sample-' +
        i +
        '.jpg | Check the dimensions against the listing | Check the bulb type before purchase |',
    ),
  ].join('\n')
  const products = productReview(report)
  assert({
    given: 'a detailed 150-row photo report',
    should: 'preserve every product with its own photo',
    actual: [
      report.length > 12000,
      AssignmentPreview.safeParse({ summary: 'Results', report }).success,
      products?.length,
      products?.at(-1)?.photo,
    ],
    expected: [true, true, 150, 'Sample-149.jpg'],
  })
})
