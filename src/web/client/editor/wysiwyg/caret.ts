/**
 * Moving the caret (architecture §7.5): Left and Right by source character, Up and Down across
 * blocks, Select All, and what a change of selection means for the run of typing.
 */

import {
  bookmarkFromSelection,
  elementFor,
  leafElementAt,
  offsetIn,
  positionAt,
  rangeOverText,
  selectedLeaf,
  textOf,
} from './bookmark.ts'
import { atomStillSelected, clearAtom, landBelow, selectAtom } from './events.ts'
import { reachable } from './handle.ts'
import type { Editor } from './mod.ts'
import type { Node } from './model.ts'
import { caretRect, cellUnder, onEdgeLine, positionFromPoint } from './navigate.ts'
import { expandAtSelection, scheduleExpand } from './repaint.ts'
import { closeTyping } from './undo.ts'

export function onSelectionChange(editor: Editor) {
  if (editor.destroyed) return
  if (editor.typing?.lastCaret && !editor.composing) {
    const now = bookmarkFromSelection(editor.root)
    const last = editor.typing.lastCaret
    if (!now || now.blockId !== last.blockId || now.start !== last.start || now.end !== last.end) closeTyping(editor)
  }
  if (editor.atom && !atomStillSelected(editor)) clearAtom(editor)
  editor.refocus(selectedLeaf(editor.root)?.dataset.node ?? null)
  scheduleExpand(editor)
}

/** Left or Right: one source character, hidden syntax included; across a block edge, the neighbor leaf. */
export function moveHorizontal(editor: Editor, direction: -1 | 1, extend: boolean): boolean {
  const selection = document.getSelection()
  if (!selection || selection.rangeCount === 0) return false
  if (!extend && !selection.isCollapsed) return false
  const focusNode = selection.focusNode
  if (!focusNode) return false
  const leaf = leafElementAt(focusNode)
  if (!leaf?.dataset.node || !editor.root.contains(leaf)) return false
  const offset = offsetIn(leaf, focusNode, selection.focusOffset)
  const length = textOf(leaf).length
  let target: HTMLElement = leaf
  let at = offset + direction
  if ((direction === 1 && offset >= length) || (direction === -1 && offset <= 0)) {
    const node = editor.doc.getNode(leaf.dataset.node)
    const neighbor = reachable(editor, direction === 1 ? node?.nextLeaf() : node?.previousLeaf())
    if (!neighbor) {
      if (direction === -1) editor.hooks.onReachTop?.()
      return true
    }
    if (neighbor.type === 'hr') {
      if (!extend) selectAtom(editor, neighbor.id)
      return true
    }
    const element = elementFor(editor.root, neighbor.id)
    if (!element) return true
    target = element
    at = direction === 1 ? 0 : textOf(element).length
  }
  const [node, nodeOffset] = positionAt(target, at)
  moveSelection(editor, selection, node, nodeOffset, extend)
  return true
}

/** Up or Down: the browser moves within a block; from its first or last line, the neighbor block at the same x (NAV-4). */
export function moveVertical(editor: Editor, direction: -1 | 1, extend: boolean): boolean {
  const selection = document.getSelection()
  if (!selection || selection.rangeCount === 0 || !selection.focusNode) return false
  const leaf = leafElementAt(selection.focusNode)
  if (!leaf?.dataset.node || !editor.root.contains(leaf)) return false
  const caret = caretRect(selection.focusNode, selection.focusOffset, leaf)
  if (editor.goalX === null) editor.goalX = caret.left
  if (!onEdgeLine(caret, leaf, direction)) return false
  const node = editor.doc.getNode(leaf.dataset.node)
  if (!node) return false
  const target = verticalTarget(editor, node, direction)
  if (!target) {
    // Up at the very start of the document goes on to the panel; elsewhere on the first line the caret stays (NAV-4).
    if (direction === -1 && !extend && offsetIn(leaf, selection.focusNode, selection.focusOffset) === 0) {
      editor.hooks.onReachTop?.()
    }
    if (direction === 1 && !extend) {
      const last = editor.doc.root.lastChild
      if (last) landBelow(editor, last)
    }
    return true
  }
  if (target.type === 'hr') {
    if (!extend) selectAtom(editor, target.id)
    return true
  }
  const element = elementFor(editor.root, target.id)
  if (!element) return true
  const box = element.getBoundingClientRect()
  const y = direction === 1 ? box.top + 2 : box.bottom - 2
  const [positionNode, positionOffset] = positionFromPoint(element, editor.goalX, y, direction === 1 ? 'start' : 'end')
  moveSelection(editor, selection, positionNode, positionOffset, extend)
  return true
}

/** The leaf Up or Down lands in: the cell in the next row for a cell, the neighbor leaf otherwise, entering a table at its edge row. */
function verticalTarget(editor: Editor, node: Node, direction: -1 | 1): Node | null {
  const row = node.parent?.type === 'table_row' ? node.parent : null
  if (row) {
    const nextRow = direction === 1 ? row.after : row.before
    if (nextRow) return nextRow.children[Math.min(node.index, nextRow.childCount - 1)] ?? null
    const table = row.parent!
    return reachable(editor, direction === 1 ? table.nextLeaf() : table.previousLeaf())
  }
  const neighbor = reachable(editor, direction === 1 ? node.nextLeaf() : node.previousLeaf())
  if (neighbor?.type === 'table_cell' && neighbor.parent?.parent) {
    const table = neighbor.parent.parent
    const edgeRow = direction === 1 ? table.firstChild : table.lastChild
    const rowElement = edgeRow ? elementFor(editor.root, edgeRow.id) : null
    const cell = rowElement ? cellUnder(rowElement, editor.goalX ?? 0, direction === 1 ? 'first' : 'last') : null
    return cell?.dataset.node ? (editor.doc.getNode(cell.dataset.node) ?? neighbor) : neighbor
  }
  return neighbor
}

function moveSelection(editor: Editor, selection: Selection, node: globalThis.Node, offset: number, extend: boolean) {
  if (extend) selection.extend(node, offset)
  else selection.collapse(node, offset)
  const leaf = leafElementAt(node)
  if (leaf?.dataset.node) editor.refocus(leaf.dataset.node)
  expandAtSelection(editor)
}

/** Select All: a fence's code, a cell's text or the front matter first; the whole document second (NAV-21). */
export function selectAll(editor: Editor): boolean {
  const selection = document.getSelection()
  if (!selection) return false
  const leaf = selectedLeaf(editor.root)
  const node = leaf?.dataset.node ? editor.doc.getNode(leaf.dataset.node) : undefined
  const scoped =
    leaf && node && (node.isVerbatim() || node.type === 'table_cell') && !wholeLeafSelected(editor, selection, leaf)
  // From the first text position to the last: a range at the root's child boundaries reads as empty.
  const range = rangeOverText(scoped ? leaf : editor.root)
  selection.removeAllRanges()
  selection.addRange(range)
  return true
}

/**
 * The root's whole contents selected from outside — an automated fill, a page's own Select All —
 * sit on the root's child boundaries, which no leaf reads; input over them is input over the whole
 * text, so the range moves onto it, from the first block's start to the last block's end.
 */
export function wholeRootAsText(editor: Editor) {
  const selection = document.getSelection()
  const range = selection && selection.rangeCount > 0 ? selection.getRangeAt(0) : null
  if (!selection || !range || range.startContainer !== editor.root || range.endContainer !== editor.root) return
  if (range.startOffset !== 0 || range.endOffset !== editor.root.childNodes.length) return
  const leaves = editor.root.querySelectorAll<HTMLElement>('.end-block[data-node]')
  const first = leaves[0]
  const last = leaves[leaves.length - 1]
  if (!first || !last) return
  const text = document.createRange()
  text.setStart(...positionAt(first, 0))
  text.setEnd(...positionAt(last, textOf(last).length))
  selection.removeAllRanges()
  selection.addRange(text)
}

function wholeLeafSelected(editor: Editor, selection: Selection, leaf: HTMLElement): boolean {
  if (selection.isCollapsed || selection.rangeCount === 0) return false
  const range = selection.getRangeAt(0)
  if (leafElementAt(range.startContainer) !== leaf || leafElementAt(range.endContainer) !== leaf) return false
  const length = textOf(leaf).length
  return (
    offsetIn(leaf, range.startContainer, range.startOffset) === 0 &&
    offsetIn(leaf, range.endContainer, range.endOffset) >= length
  )
}
