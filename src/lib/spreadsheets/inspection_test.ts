import { assert, test } from '#test'
import { cellPage, cellWindow, formatRange, formulaReferences, type CellRequest } from './inspection.ts'

test('formula references are tab-qualified, ordered and distinct', () => {
  assert({
    given: 'absolute and relative references, quoted strings, functions, names and an apostrophe',
    should: 'return only directly addressed cells and bounded ranges',
    actual: formulaReferences(
      `=IF(B2="C3",SUM('Ops'' Plan'!$B$2:$D4)+Budget!D5+LOG10(B2),INDIRECT("A9"))+unit3+1E10`,
      'Totals',
    ),
    expected: ["'Totals'!B2", "'Ops'' Plan'!B2:D4", "'Budget'!D5"],
  })
})

test('cell continuations preserve blanks, tab boundaries and a partial row', () => {
  const input: CellRequest = { ranges: ["'First tab'!$B$3:D670", 'Final!Z5'] }
  const first = cellPage(input, cellWindow(input), () => undefined)
  if (!first.next) throw new Error('Expected a continuation')
  const last = cellWindow(first.next)
  const page = cellPage(first.next, last, () => ({ kind: 'literal', value: false }))
  assert({
    given: '2000 blank positions followed by five values',
    should: 'continue at the first unchecked column, without reading a cell twice',
    actual: [
      first.checked,
      first.complete,
      last.windows.map(formatRange),
      page.cells.map((cell) => cell.address),
      page.complete,
    ],
    expected: [
      2000,
      false,
      ["'First tab'!D669", "'First tab'!B670:D670", "'Final'!Z5"],
      ["'First tab'!D669", "'First tab'!B670", "'First tab'!C670", "'First tab'!D670", "'Final'!Z5"],
      true,
    ],
  })
})

test('detailed inspection stays bounded even for long cells and resumes within a row', () => {
  const input = { ranges: ['Atlas!A1:C1'] }
  const value = 'x'.repeat(35000)
  const read = (request: CellRequest) => cellPage(request, cellWindow(request), () => ({ kind: 'literal', value }))
  const first = read(input)
  const second = read(first.next!)
  const third = read(second.next!)
  assert({
    given: 'a row too big to deliver at once',
    should: 'return the complete value for each cell on successive pages',
    actual: [first, second, third].map((page) => [
      page.cells[0].address,
      page.cells.length,
      page.checked,
      page.complete,
    ]),
    expected: [
      ["'Atlas'!A1", 1, 1, false],
      ["'Atlas'!B1", 1, 1, false],
      ["'Atlas'!C1", 1, 1, true],
    ],
  })
})
