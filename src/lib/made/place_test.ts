import { assert, test } from '#test'
import { PlainDate } from '#universal/dates/nbdt/mod.ts'
import { dayPlaceOf, madeFolder } from './place.ts'

test('what Sky makes on a day is kept in that day’s own folder for it', () => {
  assert({
    given: 'the root of the days’ files and a day',
    should: 'name the Sky Made folder inside that day',
    actual: madeFolder('/data/attachments', new PlainDate('2026-12-08')),
    expected: '/data/attachments/2026/12/08/sky-made',
  })
})

test('a file kept with a day says which day, and which folder inside it', () => {
  assert({
    given: 'a file in a day’s Sky Made folder, one loose in the day, and one in a folder two deep',
    should: 'give the day and the folder as the day’s Files page names them',
    actual: [
      dayPlaceOf('/data/attachments/2026/12/08/sky-made/Atlas-one-pager.pdf', '/data/attachments'),
      dayPlaceOf('/data/attachments/2026/12/08/invite.png', '/data/attachments'),
      dayPlaceOf('/data/attachments/2026/12/08/photos/raw/a.heic', '/data/attachments'),
    ],
    expected: [
      { day: '2026-12-08', folder: 'sky-made' },
      { day: '2026-12-08', folder: '' },
      { day: '2026-12-08', folder: 'photos/raw' },
    ],
  })
  assert({
    given: 'a file on the Desktop, one in a folder that is not a day, and one in a day that is no date',
    should: 'say none of them is kept with a day',
    actual: [
      dayPlaceOf('/Users/jane/Desktop/a.pdf', '/data/attachments'),
      dayPlaceOf('/data/attachments/2026/a.pdf', '/data/attachments'),
      dayPlaceOf('/data/attachments/2026/13/40/a.pdf', '/data/attachments'),
    ],
    expected: [null, null, null],
  })
})
