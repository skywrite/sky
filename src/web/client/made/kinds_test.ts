import { assert, test } from '#test'
import { kindFacts, kindLine } from './kinds.ts'

test("a kind's line says what the thing is, and an unknown kind still shows", () => {
  assert({
    given: 'a PDF, a Notion table, a run of images, and a kind the page was not written for',
    should: 'name each plainly, let a count of images stand alone, and fall back to a file',
    actual: [
      kindLine('pdf'),
      kindLine('page', 'table'),
      kindLine('image', '3 images'),
      kindLine('podcast'),
      kindFacts('podcast').tint,
    ],
    expected: ['PDF', 'Notion page, table', '3 images', 'File', 'quiet'],
  })
})
