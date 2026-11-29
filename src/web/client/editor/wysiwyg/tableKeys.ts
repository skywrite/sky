/**
 * Tables in the editor (architecture §12.6): Enter and Tab in a cell, the row and column actions,
 * and the tools the focused table wears. The table model is `tables.ts`.
 */

import { at, bookmarkFromSelection } from './bookmark.ts'
import { landBelow } from './events.ts'
import type { Editor } from './mod.ts'
import type { Node } from './model.ts'
import { anchorsAround } from './structure.ts'
import {
  cellAt,
  cellBelow,
  cellPosition,
  columnCount,
  deleteColumn,
  deleteRow,
  insertColumn,
  insertRow,
  moveColumn,
  moveRow,
  nextCell,
  previousCell,
  setAlignment,
} from './tables.ts'
import { insertText } from './typing.ts'

/** Enter in a cell: the cell below, its content selected; from the last row, the block after (ENT-17). Shift+Enter is a `<br>`; Cmd+Enter a new row (ENT-8). */
export function enterInCell(editor: Editor, cell: Node, shift: boolean, modifier: boolean) {
  const position = cellPosition(cell)
  if (!position) return
  if (shift) {
    insertText(editor, '<br>')
    return
  }
  if (modifier) {
    editor.transact(anchorsAround(position.table), bookmarkFromSelection(editor.root), () => {
      const row = insertRow(editor.doc, position.table, position.rowIndex + 1)
      const target = row.children[position.colIndex] ?? row.firstChild!
      return { caret: at(target.id, 0) }
    })
    return
  }
  const below = cellBelow(cell)
  if (below) {
    editor.place(below.id, 0, below.text.length)
    return
  }
  const after = position.table.nextLeaf()
  if (after && after.type !== 'hr') editor.place(after.id, 0)
  else landBelow(editor, position.table)
}

/** Tab in a cell: the next cell, selected; a new row after the last cell. Shift+Tab: the previous cell (TAB-5). */
export function tabInCell(editor: Editor, cell: Node, shift: boolean) {
  const target = shift ? previousCell(cell) : nextCell(cell)
  if (target) {
    editor.place(target.id, 0, target.text.length)
    return
  }
  if (shift) return
  const position = cellPosition(cell)
  if (!position) return
  editor.transact(anchorsAround(position.table), bookmarkFromSelection(editor.root), () => {
    const row = insertRow(editor.doc, position.table, position.table.childCount)
    return { caret: at(row.firstChild!.id, 0) }
  })
}

/** Cmd+Shift+Backspace in a row deletes it (DEL-20). */
export function deleteCurrentRow(editor: Editor): boolean {
  const current = editor.current()
  if (!current || current.node.type !== 'table_cell') return false
  const position = cellPosition(current.node)
  if (!position) return false
  return tableTransaction(editor, position, () => deleteRow(editor.doc, position.table, position.rowIndex) !== null)
}

/** Runs a table change and lands the caret in the same logical cell, or after a table that went. */
function tableTransaction(
  editor: Editor,
  position: { table: Node; rowIndex: number; colIndex: number },
  run: () => boolean,
): boolean {
  const { table } = position
  const neighbor = table.nextLeaf() ?? table.previousLeaf()
  return editor.transact(anchorsAround(table), bookmarkFromSelection(editor.root), () => {
    if (!run()) return null
    if (!editor.doc.getNode(table.id)) {
      editor.ensureBlock()
      const landing = neighbor && editor.doc.getNode(neighbor.id) ? neighbor : editor.doc.root.firstLeaf()
      return { caret: landing.type === 'hr' ? null : at(landing.id, 0) }
    }
    const cell = cellAt(table, position.rowIndex, position.colIndex)
    return { caret: cell ? at(cell.id, 0) : null }
  })
}

/** A button of the table tools, acting on the cell the caret is in (TBL-2, TBL-3, TBL-6). */
export function tableAction(editor: Editor, action: string) {
  const current = editor.current()
  if (!current || current.node.type !== 'table_cell') return
  const position = cellPosition(current.node)
  if (!position) return
  const { table, rowIndex, colIndex } = position
  const columns = columnCount(table)
  const rows = table.childCount
  const run: Record<string, () => boolean> = {
    'row-above': () => (insertRow(editor.doc, table, Math.max(1, rowIndex)), true),
    'row-below': () => (insertRow(editor.doc, table, rowIndex + 1), true),
    'row-delete': () => deleteRow(editor.doc, table, rowIndex) !== null,
    'row-up': () => moveRow(table, rowIndex, rowIndex - 1),
    'row-down': () => moveRow(table, rowIndex, rowIndex + 1),
    'col-left': () => (insertColumn(editor.doc, table, colIndex), true),
    'col-right': () => (insertColumn(editor.doc, table, colIndex + 1), true),
    'col-delete': () => deleteColumn(editor.doc, table, colIndex) !== null,
    'col-back': () => moveColumn(table, colIndex, colIndex - 1),
    'col-forward': () => moveColumn(table, colIndex, colIndex + 1),
    'align-left': () => (setAlignment(table, colIndex, 'left'), true),
    'align-center': () => (setAlignment(table, colIndex, 'center'), true),
    'align-right': () => (setAlignment(table, colIndex, 'right'), true),
    'align-none': () => (setAlignment(table, colIndex, null), true),
    'table-delete': () => (editor.doc.removeWithEmptyAncestors(table), true),
  }
  const step = run[action]
  if (!step) return
  const landing = {
    table,
    rowIndex:
      action === 'row-up'
        ? rowIndex - 1
        : action === 'row-down'
          ? rowIndex + 1
          : action === 'row-above' && rowIndex > 0
            ? rowIndex + 1
            : Math.min(rowIndex, rows - 1),
    colIndex:
      action === 'col-back'
        ? colIndex - 1
        : action === 'col-forward'
          ? colIndex + 1
          : action === 'col-left'
            ? colIndex + 1
            : Math.min(colIndex, columns - 1),
  }
  tableTransaction(editor, landing, step)
}

/** The focused table wears its tools; any other table sheds them. */
export function ensureTableTools(editor: Editor, leaf: HTMLElement | null) {
  const figure = leaf?.closest<HTMLElement>('figure[data-type="table"]') ?? null
  const existing = editor.root.querySelector<HTMLElement>('.table-tools')
  if (existing && existing.parentElement !== figure) existing.remove()
  if (!figure || figure.querySelector('.table-tools')) return
  const tools = document.createElement('div')
  tools.className = 'table-tools'
  tools.setAttribute('data-chrome', '')
  tools.contentEditable = 'false'
  const group = (label: string, buttons: Array<[string, string, string]>) =>
    `<span>${label}${buttons.map(([action, text, title]) => `<button type="button" data-table-action="${action}" title="${title}">${text}</button>`).join('')}</span>`
  tools.innerHTML =
    group('Row', [
      ['row-above', '+↑', 'Add a row above'],
      ['row-below', '+↓', 'Add a row below'],
      ['row-up', '↑', 'Move the row up'],
      ['row-down', '↓', 'Move the row down'],
      ['row-delete', '✕', 'Delete the row'],
    ]) +
    group('Column', [
      ['col-left', '+←', 'Add a column before'],
      ['col-right', '+→', 'Add a column after'],
      ['col-back', '←', 'Move the column left'],
      ['col-forward', '→', 'Move the column right'],
      ['col-delete', '✕', 'Delete the column'],
    ]) +
    group('Align', [
      ['align-left', '⇤', 'Align the column left'],
      ['align-center', '↔', 'Center the column'],
      ['align-right', '⇥', 'Align the column right'],
      ['align-none', '·', 'No alignment'],
    ]) +
    group('', [['table-delete', 'Delete table', 'Delete the table']])
  figure.prepend(tools)
}
