import { assert, test } from '#test'
import { entriesOfNote, noteCreated } from './dayNotes.ts'

const IMAGE_NOTE = [
  '# An invitation for the beach house weekend',
  '',
  '**Prompt:** An invitation for the beach house weekend,',
  'in a warm watercolor style',
  '',
  '**Brief:** The person wants something to send to friends.',
  '',
  'Settings: image-model, quality high, 1024x1536',
  '',
  '**Reference images:** house.png, sea.jpg',
  '',
  '- /Users/jane/Desktop/beach-house-invitation.png',
  '- /Users/jane/Desktop/beach-house-invitation-2.png',
  '',
  '## Report',
  '',
  'Saved 2 images.',
  '- /Users/jane/Desktop/not-a-made-file.png',
  '',
].join('\n')

const MISSION_NOTE = [
  '# Widget-V2 launch budget',
  '',
  "**Mission:** Build a budget sheet from Maria's email and flag anything over 10k",
  '',
  '- created: [Widget-V2 launch budget](https://docs.google.com/spreadsheets/d/f1/edit)',
  '- updated: [Team-Survey results](https://docs.google.com/presentation/d/f2/edit)',
  '- read: [Launch notes](https://docs.google.com/document/d/f3/edit)',
  '- updated: [Untitled draft](f4)',
  '',
  '## Report',
  '',
  'Built three tabs.',
  '- created: [A link the report only talks about](https://docs.google.com/document/d/f9/edit)',
  '',
].join('\n')

test('an image note tells of one made thing with its files, prompt and references', () => {
  const entries = entriesOfNote({
    kind: 'image',
    rel: 'time/2026/W49/12-05/actions/images/09-30_image_An-invitation-for-the-beach-house.md',
    day: '2026-12-05',
    created: '2026-12-05 09:30',
    markdown: IMAGE_NOTE,
  })
  assert({
    given: 'the note an image run leaves in the day',
    should: 'give one image named by its heading, with the files above the report only',
    actual: entries,
    expected: [
      {
        id: '2026-12-05_09-30_image_An-invitation-for-the-beach-house',
        kind: 'image',
        title: 'An invitation for the beach house weekend',
        action: 'created',
        created: '2026-12-05 09:30',
        paths: ['/Users/jane/Desktop/beach-house-invitation.png', '/Users/jane/Desktop/beach-house-invitation-2.png'],
        note: 'time/2026/W49/12-05/actions/images/09-30_image_An-invitation-for-the-beach-house.md',
        brief: 'An invitation for the beach house weekend,\nin a warm watercolor style',
        from: [{ label: 'house.png' }, { label: 'sea.jpg' }],
        detail: '2 images',
      },
    ],
  })
})

test('a mission note tells of each file it made or changed, made from what it read', () => {
  const entries = entriesOfNote({
    kind: 'googleDoc',
    rel: 'time/2026/W49/12-05/actions/google-docs/16-20_gsheet_Widget-V2-launch-budget.md',
    day: '2026-12-05',
    created: '2026-12-05 16:20',
    markdown: MISSION_NOTE,
  })
  assert({
    given: 'a mission that created a sheet, changed a deck, changed a file known only by id, and read a doc',
    should: 'give the three it touched, numbered, each with the mission and the doc it read',
    actual: entries.map((entry) => [entry.id.split('~')[1], entry.kind, entry.title, entry.action, entry.url ?? null]),
    expected: [
      ['1', 'spreadsheet', 'Widget-V2 launch budget', 'created', 'https://docs.google.com/spreadsheets/d/f1/edit'],
      ['2', 'slides', 'Team-Survey results', 'updated', 'https://docs.google.com/presentation/d/f2/edit'],
      ['3', 'file', 'Untitled draft', 'updated', null],
    ],
  })
  assert({
    given: 'the same note',
    should: 'carry the mission as what Sky was told, and the read doc as a source',
    actual: [entries[0]?.brief, entries[0]?.from],
    expected: [
      "Build a budget sheet from Maria's email and flag anything over 10k",
      [{ label: 'Launch notes', url: 'https://docs.google.com/document/d/f3/edit' }],
    ],
  })
})

test('a note with no stamp of its own takes its time from its file name', () => {
  assert({
    given: 'a stamp with a single-digit hour, a missing stamp, and a file name with no time',
    should: 'pad the hour, read the name, and fall back to the start of the day',
    actual: [
      noteCreated({ created: '2026-12-05 9:05', day: '2026-12-05', rel: 'a/09-05_image_X.md' }),
      noteCreated({ created: undefined, day: '2026-12-05', rel: 'a/14-12_gdoc_Offer-letter.md' }),
      noteCreated({ created: 42, day: '2026-12-05', rel: 'a/Offer-letter.md' }),
    ],
    expected: ['2026-12-05 09:05', '2026-12-05 14:12', '2026-12-05 00:00'],
  })
  assert({
    given: 'an image note that lists no file',
    should: 'tell of nothing',
    actual: entriesOfNote({
      kind: 'image',
      rel: 'a/09-05_image_X.md',
      day: '2026-12-05',
      created: null,
      markdown: '# X\n',
    }),
    expected: [],
  })
})
