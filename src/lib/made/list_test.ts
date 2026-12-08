import { assert, test } from '#test'
import { mergeMade } from './list.ts'
import type { MadeEntry, MadeRecord } from './types.ts'

const record = (fields: Partial<MadeRecord> & Pick<MadeRecord, 'id' | 'kind' | 'title' | 'created'>): MadeRecord => ({
  schema: 1,
  action: 'created',
  at: 0,
  tool: 'test',
  ...fields,
})

const note = (fields: Partial<MadeEntry> & Pick<MadeEntry, 'id' | 'kind' | 'title' | 'created'>): MadeEntry => ({
  action: 'created',
  ...fields,
})

test('a thing Sky recorded is listed once, though its day note tells of it too', () => {
  const merged = mergeMade(
    [
      record({
        id: '2026-12-05_093000_Beach-house-invitation',
        kind: 'image',
        title: 'Beach house invitation',
        created: '2026-12-05 09:30',
        ask: 'make an invitation for the beach house weekend',
        thread: 'thread-1',
        note: 'time/2026/W49/12-05/actions/images/09-30_image_Beach-house-invitation.md',
      }),
    ],
    [
      note({
        id: '2026-12-05_09-30_image_Beach-house-invitation',
        kind: 'image',
        title: 'Beach house invitation',
        created: '2026-12-05 09:30',
        brief: 'An invitation for the beach house weekend',
        note: 'time/2026/W49/12-05/actions/images/09-30_image_Beach-house-invitation.md',
      }),
      note({
        id: '2026-12-01_10-00_image_Lighthouse',
        kind: 'image',
        title: 'Lighthouse',
        created: '2026-12-01 10:00',
        note: 'time/2026/W49/12-01/actions/images/10-00_image_Lighthouse.md',
      }),
    ],
  )
  assert({
    given: 'a record that names its day note, that note, and an older note with no record',
    should: 'list the record with the words that asked for it, then the older note, and not the note twice',
    actual: merged.map((entry) => [entry.id, entry.ask ?? null]),
    expected: [
      ['2026-12-05_093000_Beach-house-invitation', 'make an invitation for the beach house weekend'],
      ['2026-12-01_10-00_image_Lighthouse', null],
    ],
  })
})

test('a file Sky made and later changed is one line with a history', () => {
  const url = 'https://docs.google.com/spreadsheets/d/f1/edit'
  const merged = mergeMade(
    [
      record({
        id: '2026-12-05_162000_Widget-V2-launch-budget',
        kind: 'spreadsheet',
        title: 'Widget-V2 launch budget',
        created: '2026-12-05 16:20',
        action: 'updated',
        url,
        ask: 'flag anything over 10k',
      }),
    ],
    [
      note({
        id: '2026-12-03_10-00_gsheet_Widget-V2-launch-budget~1',
        kind: 'spreadsheet',
        title: 'Widget-V2 launch budget',
        created: '2026-12-03 10:00',
        url,
        brief: 'Build a budget sheet',
        note: 'time/2026/W49/12-03/actions/google-docs/10-00_gsheet_Widget-V2-launch-budget.md',
      }),
      note({
        id: '2026-12-04_11-05_gslides_Team-Survey-results~1',
        kind: 'slides',
        title: 'Team-Survey results',
        created: '2026-12-04 11:05',
        url: 'https://docs.google.com/presentation/d/f2/edit',
      }),
    ],
  )
  assert({
    given: 'a sheet created on one day and changed on a later one, and a deck in between',
    should: 'list the sheet once at its latest change, with the day it was created as its history, above the deck',
    actual: merged.map((entry) => [entry.title, entry.created, (entry.history ?? []).map((touch) => touch.created)]),
    expected: [
      ['Widget-V2 launch budget', '2026-12-05 16:20', ['2026-12-03 10:00']],
      ['Team-Survey results', '2026-12-04 11:05', []],
    ],
  })
})

test('a PDF made again in the same chat is a revision; one from another chat is its own', () => {
  const merged = mergeMade(
    [
      record({
        id: 'a',
        kind: 'pdf',
        title: 'Atlas board one-pager',
        created: '2026-12-06 08:30',
        at: 1,
        thread: 't1',
      }),
      record({
        id: 'b',
        kind: 'pdf',
        title: 'atlas board one-pager 2',
        created: '2026-12-06 08:42',
        at: 2,
        thread: 't1',
      }),
      record({
        id: 'c',
        kind: 'pdf',
        title: 'Atlas board one-pager',
        created: '2026-12-06 08:42',
        at: 3,
        thread: 't2',
      }),
      record({
        id: 'd',
        kind: 'image',
        title: 'Atlas board one-pager',
        created: '2026-12-06 08:42',
        at: 4,
        thread: 't1',
      }),
    ],
    [],
  )
  assert({
    given: 'two PDFs of one title from one chat, the same title from another chat, and an image of that title',
    should: 'fold the first PDF under its revision and list the other two apart, the latest moment first',
    actual: merged.map((entry) => [entry.id, (entry.history ?? []).map((touch) => touch.id)]),
    expected: [
      ['d', []],
      ['c', []],
      ['b', ['a']],
    ],
  })
})

test('a podcast made again in the same chat is a revision of the first', () => {
  const merged = mergeMade(
    [
      record({
        id: 'a',
        kind: 'podcast',
        title: 'Week 49 in review',
        created: '2026-12-06 09:14',
        at: 1,
        thread: 't1',
      }),
      record({
        id: 'b',
        kind: 'podcast',
        title: 'Week 49 in review',
        created: '2026-12-06 09:40',
        at: 2,
        thread: 't1',
      }),
      record({
        id: 'c',
        kind: 'podcast',
        title: 'Atlas kickoff recap',
        created: '2026-12-06 09:50',
        at: 3,
        thread: 't1',
      }),
    ],
    [],
  )
  assert({
    given: 'one episode recorded twice in a chat, and another episode from the same chat',
    should: 'fold the first recording under the second and list the other on its own',
    actual: merged.map((entry) => [entry.id, (entry.history ?? []).map((touch) => touch.id)]),
    expected: [
      ['c', []],
      ['b', ['a']],
    ],
  })
})
