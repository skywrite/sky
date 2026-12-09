import { assert, test } from '#test'
import {
  askedItem,
  askLine,
  fileHref,
  filterItems,
  filtersOf,
  groupByDay,
  madeCallHref,
  madeHref,
  type MadeItem,
  openHref,
  previewHref,
  removedLine,
  removeLabel,
} from './items.ts'

function item(overrides: Partial<MadeItem> = {}): MadeItem {
  return {
    id: '2026-12-06_084233_Atlas-board-one-pager',
    kind: 'pdf',
    title: 'Atlas board one-pager',
    detail: null,
    created: '2026-12-06 08:42',
    day: '2026-12-06',
    dayLabel: 'Today',
    time: '08:42',
    ask: 'turn the Q4 numbers into a one-pager for the board',
    brief: null,
    chat: { thread: 'thread-1', saved: null, gone: false },
    calls: ['call-1'],
    url: null,
    file: { name: 'atlas-board-one-pager.pdf', place: 'the Desktop', present: true, folder: null },
    shown: [0],
    note: null,
    from: [],
    about: [],
    history: [],
    seconds: null,
    parts: [],
    ...overrides,
  }
}

const sheet = item({
  id: 'sheet',
  kind: 'spreadsheet',
  title: 'Widget-V2 launch budget',
  created: '2026-12-05 16:20',
  day: '2026-12-05',
  dayLabel: 'Yesterday',
  ask: null,
  brief: 'Build a budget sheet',
  calls: [],
  url: 'https://docs.google.com/spreadsheets/d/f1/edit',
  file: null,
  shown: [],
})
const page = item({ id: 'page', kind: 'page', title: 'Onboarding checklist', day: '2026-12-05', dayLabel: 'Yesterday' })

test('the filters are the kinds the list holds, and one kind needs none', () => {
  assert({
    given: 'a PDF, a sheet and a Notion page; then PDFs alone; then nothing',
    should: 'offer All and each kind present in a fixed order, and no filter for one kind or none',
    actual: [filtersOf([item(), sheet, page]), filtersOf([item(), item({ id: 'b' })]), filtersOf([])],
    expected: [['all', 'documents', 'spreadsheets', 'pdfs'], [], []],
  })
  assert({
    given: 'a PDF, a podcast and an image',
    should: 'offer podcasts between PDFs and images, and keep only the podcast under its filter',
    actual: [
      filtersOf([item(), item({ id: 'p', kind: 'podcast' }), item({ id: 'i', kind: 'image' })]),
      filterItems([item(), item({ id: 'p', kind: 'podcast' })], 'podcasts').map((each) => each.id),
    ],
    expected: [['all', 'pdfs', 'podcasts', 'images'], ['p']],
  })
  assert({
    given: 'the same three under each filter',
    should: 'keep all of them, then the page as a document, then the PDF',
    actual: [
      filterItems([item(), sheet, page], 'all').length,
      filterItems([item(), sheet, page], 'documents').map((each) => each.id),
      filterItems([item(), sheet, page], 'pdfs').map((each) => each.title),
    ],
    expected: [3, ['page'], ['Atlas board one-pager']],
  })
})

test('the list is grouped by the day each thing was made, in the order it came', () => {
  assert({
    given: "today's PDF followed by two things from yesterday",
    should: 'make one group per day, keeping the order',
    actual: groupByDay([item(), sheet, page]).map((group) => [group.label, group.items.map((each) => each.id)]),
    expected: [
      ['Today', ['2026-12-06_084233_Atlas-board-one-pager']],
      ['Yesterday', ['sheet', 'page']],
    ],
  })
})

test("the line under a title is the person's words in quotes, else what Sky was told", () => {
  assert({
    given:
      'a thing a chat was asked for, one known only by its mission, one with neither, and an image titled by its own prompt',
    should: 'quote the first, show the second plainly, and show nothing where there is nothing more to say',
    actual: [
      askLine(item()),
      askLine(sheet),
      askLine({ title: 'Untitled', ask: null, brief: null }),
      askLine({
        title: 'An invitation for the beach house weekend, in a warm…',
        ask: null,
        brief: 'An invitation for the beach house weekend,\nin a warm watercolor style with soft light',
      }),
    ],
    expected: ['“turn the Q4 numbers into a one-pager for the board”', 'Build a budget sheet', null, null],
  })
})

test('a thing opens where it lives, and is found by its own id or the tool call that made it', () => {
  assert({
    given: 'a PDF on this Mac, a sheet in Google, a PDF whose file is gone, and the second of several images',
    should: 'open the served file, the Google address, nothing, and that image',
    actual: [openHref(item()), openHref(sheet), openHref(item({ shown: [] })), fileHref('a thing', 2)],
    expected: [
      '/made/_api/file/2026-12-06_084233_Atlas-board-one-pager',
      'https://docs.google.com/spreadsheets/d/f1/edit',
      null,
      '/made/_api/file/a%20thing?n=2',
    ],
  })
  assert({
    given: 'addresses naming the PDF by id, by its tool call, an unknown call, and nothing',
    should: 'find the PDF twice and nothing twice',
    actual: [
      askedItem([sheet, item()], `?item=${encodeURIComponent(item().id)}`)?.kind,
      askedItem([sheet, item()], new URL(madeCallHref('call-1'), 'http://localhost').search)?.kind,
      askedItem([sheet, item()], '?call=call-9'),
      askedItem([sheet, item()], ''),
    ],
    expected: ['pdf', 'pdf', undefined, undefined],
  })
  assert({
    given: 'the page with and without a thing named, and a PDF to picture',
    should: 'give the addresses the page and the service share',
    actual: [madeHref(), madeHref('a thing'), previewHref('a thing')],
    expected: ['/made', '/made?item=a%20thing', '/made/_api/preview/a%20thing'],
  })
})

test('taking a thing off the list says what it will do, and then what it did', () => {
  const gone = item({ file: { name: 'atlas-board-one-pager.pdf', place: 'the Desktop', present: false, folder: null } })
  assert({
    given: 'a PDF on this Mac, a sheet that lives in Google, and a PDF whose file is already gone',
    should: 'offer Delete only where a file would go to the Trash',
    actual: [removeLabel(item()), removeLabel(sheet), removeLabel(gone)],
    expected: ['Delete', 'Remove from Sky Made', 'Remove from Sky Made'],
  })
  assert({
    given: 'the same three once they are off the list',
    should: 'say what moved to the Trash, and for the sheet that it is still where it lives',
    actual: [removedLine(item(), 1), removedLine(sheet, 0, 'Google Sheets'), removedLine(gone, 0)],
    expected: [
      'Moved “Atlas board one-pager” to the Trash',
      'Removed “Widget-V2 launch budget” from Sky Made. It is still in Google Sheets.',
      'Removed “Atlas board one-pager” from Sky Made',
    ],
  })
  assert({
    given: 'a thing with a very long title',
    should: 'cut the title so the sentence still fits the notice',
    actual: removedLine(item({ title: 'A very long title that goes on and on past what a notice can hold' }), 1),
    expected: 'Moved “A very long title that goes on and on past what…” to the Trash',
  })
})
