/**
 * Enter, Backspace and Delete at block edges, selections deleted, and Tab (architecture §8): the
 * editor's side of each structural key. The caret is read, the model changed through `delete.ts`,
 * `split.ts` and `lists.ts`, and the step recorded as one command.
 */

import { at, type Bookmark, leafElementAt, offsetIn } from './bookmark.ts'
import {
  backspaceAtStart as modelBackspaceAtStart,
  deleteAcross,
  deleteAtEnd as modelDeleteAtEnd,
  widenSelection,
} from './delete.ts'
import { selectedLeaves } from './format.ts'
import { reachable } from './handle.ts'
import { indentItem, outdentItem, unnest } from './lists.ts'
import type { Editor } from './mod.ts'
import type { Node } from './model.ts'
import { splitBlock } from './split.ts'
import { anchorsAround } from './structure.ts'
import { enterInCell, tabInCell } from './tableKeys.ts'
import { insertText } from './typing.ts'

export function enter(editor: Editor, shift: boolean, modifier: boolean) {
  const current = editor.current()
  if (!current) return
  const { node, bookmark } = current
  const caret = bookmark.start
  if (node.type === 'table_cell') {
    enterInCell(editor, node, shift, modifier)
    return
  }
  if (node.isVerbatim()) {
    const atEnd = caret === node.text.length
    const emptyLastLine = atEnd && node.text.endsWith('\n')
    // Shift+Enter always stays inside (ENT-7); Enter leaves on an empty last line or with a modifier at the end.
    if (node.type !== 'definition' && (shift || (!emptyLastLine && !(modifier && atEnd)))) {
      // A newline keeps the current line's indentation (FEN-2).
      const lineStart = node.text.lastIndexOf('\n', caret - 1) + 1
      const indent = /^[ \t]*/.exec(node.text.slice(lineStart, caret))?.[0] ?? ''
      insertText(editor, `\n${indent}`)
      return
    }
    editor.transact(anchorsAround(node), bookmark, () => {
      if (emptyLastLine) node.text = node.text.slice(0, -1)
      const following = node.after
      if (node.type === 'definition' && node.text.length === 0) {
        node.clearAttrs()
        node.type = 'paragraph'
        return { caret: at(node.id, 0) }
      }
      if (following?.type === 'paragraph' && following.text.length === 0) {
        // The empty paragraph the block was created with is the way out.
        return { caret: at(following.id, 0) }
      }
      const after = editor.doc.createNode('paragraph')
      node.addAfter(after)
      return { caret: at(after.id, 0) }
    })
    return
  }
  if (shift && node.type === 'paragraph') {
    // A soft break inside the block (ENT-7).
    insertText(editor, '\n')
    return
  }
  if (modifier && node.parent?.type === 'list_item') {
    // A new paragraph inside the same item (ENT-8).
    editor.transact(anchorsAround(node), bookmark, () => {
      const after = editor.doc.createNode('paragraph')
      node.addAfter(after)
      return { caret: at(after.id, 0) }
    })
    return
  }
  editor.transact(anchorsAround(node), bookmark, () => {
    const result = splitBlock(editor.doc, node, caret, editor.context)
    return { caret: at(result.leaf.id, result.offset) }
  })
}

export function backspaceAtStart(editor: Editor) {
  const current = editor.current()
  if (!current) return
  const previous = current.node.previousLeaf()
  // The panel's front matter is not a block to join into.
  if (previous && !reachable(editor, previous)) return
  const anchors = anchorsAround(...(previous ? [previous, current.node] : [current.node]))
  editor.transact(anchors, current.bookmark, () => {
    const landing = modelBackspaceAtStart(editor.doc, current.node)
    return landing ? { caret: at(landing.leaf.id, landing.offset) } : null
  })
}

export function deleteAtEnd(editor: Editor) {
  const current = editor.current()
  if (!current) return
  const next = current.node.nextLeaf()
  const anchors = anchorsAround(...(next ? [current.node, next] : [current.node]))
  editor.transact(anchors, current.bookmark, () => {
    const landing = modelDeleteAtEnd(editor.doc, current.node)
    return landing ? { caret: at(landing.leaf.id, landing.offset) } : null
  })
}

/** Deletes the selection: within one block, widened to the markers it touches (DEL-21); across blocks, by merging (DEL-22). */
export function deleteSelection(editor: Editor) {
  const selection = document.getSelection()
  if (!selection || selection.rangeCount === 0 || selection.getRangeAt(0).collapsed) return
  const range = selection.getRangeAt(0)
  const startLeaf = leafElementAt(range.startContainer)
  const endLeaf = leafElementAt(range.endContainer)
  if (!startLeaf?.dataset.node || !endLeaf?.dataset.node) return
  if (!editor.root.contains(startLeaf) || !editor.root.contains(endLeaf)) return
  const startOffset = offsetIn(startLeaf, range.startContainer, range.startOffset)
  const endOffset = offsetIn(endLeaf, range.endContainer, range.endOffset)
  const startId = startLeaf.dataset.node
  const endId = endLeaf.dataset.node
  editor.flushAll()
  editor.flush(startId)
  if (endId !== startId) editor.flush(endId)
  const start = editor.doc.getNode(startId)
  const end = editor.doc.getNode(endId)
  if (!start || !end) return
  const cursorBefore: Bookmark = {
    blockId: startId,
    start: startOffset,
    end: startId === endId ? endOffset : startOffset,
  }
  editor.transact(anchorsAround(start, end), cursorBefore, () => {
    const landing = removeSelectionModel(editor, start, startOffset, end, endOffset)
    return landing ? { caret: at(landing.leaf.id, landing.offset) } : null
  })
}

/** The model side of deleting a selection: within one block widened to its markers (DEL-21), across blocks by merging (DEL-22). */
export function removeSelectionModel(
  editor: Editor,
  start: Node,
  startOffset: number,
  end: Node,
  endOffset: number,
): { leaf: Node; offset: number } | null {
  if (start === end) {
    const [from, to] = start.isInline()
      ? widenSelection(start.text, startOffset, endOffset, editor.context)
      : [startOffset, endOffset]
    start.text = start.text.slice(0, from) + start.text.slice(to)
    return { leaf: start, offset: from }
  }
  return deleteAcross(editor.doc, start, startOffset, end, endOffset)
}

export function tab(editor: Editor, shift: boolean) {
  const selected = selectedLeaves(editor)
  if (selected && selected.leaves.length > 1 && tabItems(editor, selected.leaves, shift, selected.cursor)) return
  const current = editor.current()
  if (!current) return
  const { node, bookmark } = current
  if (node.type === 'table_cell') {
    tabInCell(editor, node, shift)
    return
  }
  if (shift && node.isVerbatim()) {
    // Shift+Tab in code takes one level of indentation off the current line (TAB-7).
    const lineStart = node.text.lastIndexOf('\n', bookmark.start - 1) + 1
    const leading = /^(\t| {1,4})/.exec(node.text.slice(lineStart))
    if (!leading) return
    editor.transact(anchorsAround(node), bookmark, () => {
      node.text = node.text.slice(0, lineStart) + node.text.slice(lineStart + leading[0].length)
      return { caret: at(node.id, Math.max(lineStart, bookmark.start - leading[0].length)) }
    })
    return
  }
  const item = node.parent?.type === 'list_item' && node.parent.firstChild === node ? node.parent : null
  if (item) {
    editor.transact(anchorsAround(item), bookmark, () => {
      const changed = shift ? outdentItem(editor.doc, item) : indentItem(editor.doc, item)
      return changed ? { caret: at(node.id, bookmark.start) } : null
    })
    return
  }
  if (shift) {
    // TAB-8: out of a quote, or the line's leading whitespace, or nothing.
    if (node.type === 'paragraph' && node.parent?.type === 'blockquote') {
      editor.transact(anchorsAround(node), bookmark, () => {
        unnest(editor.doc, node)
        return { caret: at(node.id, bookmark.start) }
      })
      return
    }
    const leading = /^[ \t]+/.exec(node.text)
    if (leading) {
      editor.transact(anchorsAround(node), bookmark, () => {
        node.text = node.text.slice(leading[0].length)
        return { caret: at(node.id, Math.max(0, bookmark.start - leading[0].length)) }
      })
    }
    return
  }
  insertText(editor, '\t')
}

/** Tab over a selection spanning items indents or outdents all of them as one step (TAB-4). */
function tabItems(editor: Editor, leaves: Node[], shift: boolean, cursor: Bookmark): boolean {
  const items: Node[] = []
  for (const leaf of leaves) {
    const item = leaf.parent?.type === 'list_item' && leaf.parent.firstChild === leaf ? leaf.parent : null
    if (item && !items.includes(item)) items.push(item)
  }
  if (items.length < 2) return false
  const first = items[0]!
  const last = items[items.length - 1]!
  return editor.transact(anchorsAround(first, last), cursor, () => {
    let changed = false
    for (const item of items) if (shift ? outdentItem(editor.doc, item) : indentItem(editor.doc, item)) changed = true
    return changed ? { caret: cursor } : null
  })
}
