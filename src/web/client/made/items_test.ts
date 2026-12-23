import { assert, test } from '#test'
import {
  askedItem,
  askLine,
  fileHref,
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

test('askLine omits a brief that duplicates the item title', () => {
  assert({
    given: 'a chat ask, a brief, neither, and an image titled by its own prompt',
    should: 'keep the ask or distinct brief and suppress a duplicated prompt',
    actual: [
      askLine(item()) !== null,
      askLine(sheet),
      askLine({ title: 'Untitled', ask: null, brief: null }),
      askLine({
        title: 'An invitation for the beach house weekend, in a warm…',
        ask: null,
        brief: 'An invitation for the beach house weekend,\nin a warm watercolor style with soft light',
      }),
    ],
    expected: [true, 'Build a budget sheet', null, null],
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

test('taking a thing off the list says what happens to its file', () => {
  const gone = item({ file: { ...item().file!, present: false } })
  assert({
    given: 'a PDF, the same PDF kept for reuse, a sheet in Google, and a PDF whose file is gone',
    should: 'offer Delete only when a file really goes to the Trash',
    actual: [removeLabel(item()), removeLabel(item(), true), removeLabel(sheet), removeLabel(gone)],
    expected: ['Delete', 'Remove from Sky Made', 'Remove from Sky Made', 'Remove from Sky Made'],
  })
  assert({
    given: 'the same four once they are off it',
    should: 'say where each one is now',
    actual: [
      removedLine(item(), 1),
      removedLine(item(), 0, undefined, true),
      removedLine(sheet, 0, 'Google Sheets'),
      removedLine(gone, 0),
    ],
    expected: [
      'Moved “Atlas board one-pager” to the Trash',
      'Removed “Atlas board one-pager” from Sky Made. It is still in Reference Files.',
      'Removed “Widget-V2 launch budget” from Sky Made. It is still in Google Sheets.',
      'Removed “Atlas board one-pager” from Sky Made',
    ],
  })
})
