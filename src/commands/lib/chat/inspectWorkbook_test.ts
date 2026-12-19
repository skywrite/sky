import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import * as path from 'node:path'
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate'
import { utils, write } from 'xlsx'
import { loadDocument } from '#lib/documents/loadDocument.ts'
import { assert, test } from '#test'
import { PlainDate } from '#universal/dates/nbdt/mod.ts'
import { createChatFileTools } from './localFileTools.ts'

function example() {
  const book = utils.book_new()
  const plan = utils.aoa_to_sheet([
    ['Total', { t: 'n', f: "'Unit Price'!$A$1*B2", v: 3.75, z: '0.0' }],
    ['Count', 3],
    ['Not calculated', { t: 'n', f: 'B1+B2' }],
    ['Disabled', false],
    ['Zero', { t: 'n', f: 'B2-B2', v: 0 }],
  ])
  utils.cell_add_comment(plan.B2, 'Units sold', 'Jane Doe')
  utils.book_append_sheet(book, plan, 'Plan')
  utils.book_append_sheet(book, utils.aoa_to_sheet([[1.25]]), 'Unit Price')
  utils.book_set_sheet_visibility(book, 1, 1)
  const entries = unzipSync(write(book, { bookType: 'xlsx', type: 'buffer' }))
  const file = 'xl/worksheets/sheet1.xml'
  const rule =
    '<dataValidations count="1"><dataValidation type="list" sqref="B2 D3:D6"><formula1>"1,2,3"</formula1></dataValidation></dataValidations>'
  entries[file] = strToU8(
    strFromU8(entries[file])
      .replace('r="B3" t="e"', 'r="B3"')
      .replace('</sheetData>', '</sheetData>' + rule),
  )
  return zipSync(entries)
}

test('chat can inspect an XLSX with its own formulas, hidden tabs and cached results', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'sky-workbook-'))
  try {
    const file = path.join(root, 'Atlas.xlsx')
    const bytes = example()
    await writeFile(file, bytes)
    const preview = await loadDocument(file)
    assert({
      given: 'a formula without a stored result in the initial attachment preview',
      should: 'identify the missing value instead of showing zero',
      actual:
        preview.success &&
        preview.document.kind === 'text' &&
        preview.document.text.includes('[no stored result] =B1+B2'),
      expected: true,
    })
    const attachments: string[] = []
    const tools = createChatFileTools({
      cwd: root,
      today: new PlainDate('2025-03-01'),
      attachmentsRoot: path.join(root, 'clips'),
      onAttachments: (files) => attachments.push(...files.map((f) => f.file)),
    })
    const inspect = tools.inspect_workbook.execute!
    const call = { toolCallId: 'inspect', messages: [], context: {} }
    const listing = await inspect({ path: 'Atlas.xlsx' }, call)
    if (!('sheets' in listing) || !listing.sheets) throw new Error(JSON.stringify(listing))
    const read = await inspect({ path: listing.path, ranges: ['Plan!B1:B5', "'Unit Price'!A1", 'Plan!D3'] }, call)
    if (!('cells' in read)) throw new Error(JSON.stringify(read))
    const [total, count, missing, disabled, zero, price, blank] = read.cells
    assert({
      given: 'a saved chat copy with a missing cache, a genuine zero, a dropdown, a note and a hidden source',
      should: 'keep formula evidence alongside stored and displayed values, with no edits or duplicate files',
      actual: [
        listing.sheets.map((s) => [s.title, s.hidden]),
        total.formula,
        total.value,
        total.displayed,
        total.references,
        count.note,
        count.validation,
        missing.kind,
        missing.formula,
        missing.value,
        missing.displayed,
        missing.error,
        disabled.value,
        zero.value,
        price.address,
        price.value,
        blank.kind,
        blank.validation,
        new Set(attachments).size,
        (await readFile(file)).equals(bytes),
        (await readFile(listing.path)).equals(bytes),
      ],
      expected: [
        [
          ['Plan', false],
          ['Unit Price', true],
        ],
        "='Unit Price'!$A$1*B2",
        3.75,
        '3.8',
        ["'Unit Price'!A1", "'Plan'!B2"],
        'Units sold',
        { type: 'list', operator: undefined, formula1: '"1,2,3"' },
        'formula',
        '=B1+B2',
        undefined,
        undefined,
        undefined,
        false,
        0,
        "'Unit Price'!A1",
        1.25,
        'blank',
        { type: 'list', operator: undefined, formula1: '"1,2,3"' },
        1,
        true,
        true,
      ],
    })
    const large = await inspect({ path: listing.path, ranges: ['Plan!A1:B1001'] }, call)
    if (!('next' in large) || !large.next || !('path' in large.next)) throw new Error('Missing workbook continuation')
    const last = await inspect(large.next, call)
    if (!('complete' in last)) throw new Error('Could not read workbook continuation')
    const invalid = await inspect({ path: listing.path, ranges: ['Other!A1'] }, call)
    assert({
      given: 'a page boundary followed by empty cells, then an unknown tab',
      should: 'continue from the stored copy and identify the missing tab with a recovery action',
      actual: [
        large.next.path,
        last.offset,
        last.checked,
        last.complete,
        'error' in invalid && invalid.error?.includes('Other'),
      ],
      expected: [listing.path, 2000, 2, true, true],
    })
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
