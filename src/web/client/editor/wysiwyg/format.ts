/**
 * Formatting commands (architecture §11.2): the shortcuts and toolbar commands for styles, links,
 * headings, lists, quotes and inserted blocks. The text rules are `style.ts` and `commands.ts`.
 */

import { at, type Bookmark, bookmarkFromSelection, elementFor, leafElementAt, offsetIn } from './bookmark.ts'
import { type BlockInsert, insertBlock, type ListKind, setHeading, toggleList, toggleQuote } from './commands.ts'
import { focusStart } from './handle.ts'
import type { Editor, EditorFormat } from './mod.ts'
import type { Node } from './model.ts'
import { anchorsAround } from './structure.ts'
import { clearFormatting, type Style, STYLES, toggleStyle } from './style.ts'
import { replaceSelectionWith } from './typing.ts'
import { closeTyping, redo, undo } from './undo.ts'

/** Cmd/Ctrl shortcuts for styles and block types; true when one applied. */
export function formatShortcut(editor: Editor, event: KeyboardEvent): boolean {
  const key = event.key.toLowerCase()
  const shift = event.shiftKey
  if (!shift) {
    switch (key) {
      case 'b':
        return toggleInline(editor, STYLES.strong)
      case 'i':
        return toggleInline(editor, STYLES.em)
      case 'u':
        return toggleInline(editor, STYLES.underline)
      case 'e':
        return toggleInline(editor, STYLES.code)
      case 'k':
        void toggleLink(editor, STYLES.link)
        return true
      case '\\':
        return clearFormat(editor)
    }
    if (/^[0-6]$/.test(key)) return heading(editor, key === '0' ? null : Number(key))
    return false
  }
  switch (event.code) {
    case 'KeyX':
      return toggleInline(editor, STYLES.strike)
    case 'KeyH':
      return toggleInline(editor, STYLES.highlight)
    case 'KeyI':
      void toggleLink(editor, STYLES.image)
      return true
    case 'KeyQ':
      return blockCommand(editor, (leaves) => toggleQuote(editor.doc, leaves))
    case 'Digit8':
      return listCommand(editor, 'ul')
    case 'Digit7':
      return listCommand(editor, 'ol')
    case 'Digit9':
      return listCommand(editor, 'task')
  }
  return false
}

/** The leaves a selection covers, in document order, with the offsets in the first and last. */
export function selectedLeaves(
  editor: Editor,
): { leaves: Node[]; start: number; end: number; cursor: Bookmark } | null {
  const selection = document.getSelection()
  if (!selection || selection.rangeCount === 0) return null
  const range = selection.getRangeAt(0)
  const startLeaf = leafElementAt(range.startContainer)
  const endLeaf = leafElementAt(range.endContainer)
  if (!startLeaf?.dataset.node || !endLeaf?.dataset.node) return null
  if (!editor.root.contains(startLeaf) || !editor.root.contains(endLeaf)) return null
  editor.flushAll()
  const start = editor.doc.getNode(startLeaf.dataset.node)
  const end = editor.doc.getNode(endLeaf.dataset.node)
  if (!start || !end) return null
  const leaves = [start]
  for (let leaf = start; leaf !== end;) {
    const next = leaf.nextLeaf()
    if (!next) break
    leaves.push(next)
    leaf = next
  }
  const startOffset = offsetIn(startLeaf, range.startContainer, range.startOffset)
  const endOffset = offsetIn(endLeaf, range.endContainer, range.endOffset)
  return {
    leaves,
    start: startOffset,
    end: endOffset,
    cursor: { blockId: start.id, start: startOffset, end: start === end ? endOffset : startOffset },
  }
}

/** Wraps or unwraps a style over the selection, block by block (FMT-1 … FMT-3). */
function toggleInline(editor: Editor, style: Style, url = ''): boolean {
  const selected = selectedLeaves(editor)
  if (!selected) return false
  const { leaves, start, end, cursor } = selected
  if (leaves.some((leaf) => !leaf.isInline())) return true
  const first = leaves[0]!
  const last = leaves[leaves.length - 1]!
  return editor.transact(anchorsAround(first, last), cursor, () => {
    let caret: Bookmark | null = null
    leaves.forEach((leaf, index) => {
      const from = index === 0 ? start : 0
      const to = index === leaves.length - 1 ? end : leaf.text.length
      if (leaves.length > 1 && from === to) return
      const styled = toggleStyle(leaf.text, from, to, style, editor.context, url)
      leaf.text = styled.text
      if (index === 0) caret = { blockId: leaf.id, start: styled.start, end: styled.end }
      if (index === leaves.length - 1 && leaves.length > 1 && caret) caret = { ...caret, end: caret.end }
    })
    if (leaves.length > 1 && caret) {
      // A selection across blocks keeps its shape: from the first leaf's styled start onward.
      const c: Bookmark = caret
      return { caret: { blockId: c.blockId, start: c.start, end: c.start } }
    }
    return { caret }
  })
}

/**
 * Links and images (FMT-4): applied at once with empty parentheses; when the clipboard turns out
 * to hold a URL and the caret still waits in those parentheses, the URL fills them.
 */
async function toggleLink(editor: Editor, style: Style) {
  if (!toggleInline(editor, style)) return
  const waiting = bookmarkFromSelection(editor.root)
  const pending = editor.history.last
  let url = ''
  try {
    const clip = (await navigator.clipboard.readText()).trim()
    if (/^(https?:\/\/|mailto:|\/|\.\.?\/)\S+$/.test(clip)) url = clip
  } catch {
    return
  }
  const now = bookmarkFromSelection(editor.root)
  if (url.length === 0 || !waiting || !now || editor.history.last !== pending) return
  if (now.blockId !== waiting.blockId || now.start !== waiting.start || now.end !== waiting.end) return
  const leaf = elementFor(editor.root, now.blockId)
  const text = leaf?.textContent ?? ''
  if (!leaf || text[now.start - 1] !== '(' || text[now.start] !== ')') return
  replaceSelectionWith(editor, url, url.length, url.length)
  closeTyping(editor)
}

/** Every inline marker in the selected blocks goes (FMT-5). */
function clearFormat(editor: Editor): boolean {
  const selected = selectedLeaves(editor)
  if (!selected) return false
  const { leaves, cursor } = selected
  const first = leaves[0]!
  const last = leaves[leaves.length - 1]!
  return editor.transact(anchorsAround(first, last), cursor, () => {
    for (const leaf of leaves) if (leaf.isInline()) leaf.text = clearFormatting(leaf.text, editor.context)
    return { caret: at(first.id, Math.min(cursor.start, first.text.length)) }
  })
}

/** Heading levels and Paragraph on the caret's block (FMT-7). */
function heading(editor: Editor, depth: number | null): boolean {
  const current = editor.current()
  if (!current) return false
  const { node, bookmark } = current
  return editor.transact(anchorsAround(node), bookmark, () => {
    const landing = setHeading(editor.doc, node, depth, bookmark.start)
    return landing ? { caret: at(landing.leaf.id, landing.offset) } : null
  })
}

function blockCommand(editor: Editor, run: (leaves: Node[]) => boolean): boolean {
  const selected = selectedLeaves(editor)
  if (!selected) return false
  const { leaves, cursor } = selected
  const first = leaves[0]!
  const last = leaves[leaves.length - 1]!
  return editor.transact(anchorsAround(first, last), cursor, () => (run(leaves) ? { caret: cursor } : null))
}

function listCommand(editor: Editor, kind: ListKind): boolean {
  const selected = selectedLeaves(editor)
  if (!selected) return false
  const { leaves, cursor } = selected
  const first = leaves[0]!
  const last = leaves[leaves.length - 1]!
  return editor.transact(anchorsAround(first, last), cursor, () => {
    const landing = toggleList(editor.doc, leaves, kind, cursor.start)
    return landing ? { caret: at(landing.leaf.id, landing.offset) } : null
  })
}

export function format(editor: Editor, command: EditorFormat) {
  editor.root.focus({ preventScroll: true })
  if (!bookmarkFromSelection(editor.root)) focusStart(editor)
  if (command === 'bold') toggleInline(editor, STYLES.strong)
  else if (command === 'italic') toggleInline(editor, STYLES.em)
  else if (command === 'strike') toggleInline(editor, STYLES.strike)
  else if (command === 'code') toggleInline(editor, STYLES.code)
  else if (command === 'link') void toggleLink(editor, STYLES.link)
  else if (command === 'heading') heading(editor, 2)
  else if (command === 'heading1') heading(editor, 1)
  else if (command === 'heading2') heading(editor, 2)
  else if (command === 'heading3') heading(editor, 3)
  else if (command === 'paragraph') heading(editor, null)
  else if (command === 'bullets') listCommand(editor, 'ul')
  else if (command === 'numbers') listCommand(editor, 'ol')
  else if (command === 'tasks') listCommand(editor, 'task')
  else if (command === 'quote') blockCommand(editor, (leaves) => toggleQuote(editor.doc, leaves))
  else if (command === 'codeblock' || command === 'table' || command === 'divider') insertBlockAt(editor, command)
  else if (command === 'undo') undo(editor)
  else redo(editor)
}

/** A code block, table or divider at the caret, as one undo step (INS-1). */
function insertBlockAt(editor: Editor, kind: BlockInsert): boolean {
  const current = editor.current()
  if (!current) return false
  const { node, bookmark } = current
  return editor.transact(anchorsAround(node), bookmark, () => {
    const landing = insertBlock(editor.doc, node, kind)
    return landing ? { caret: at(landing.leaf.id, landing.offset) } : null
  })
}
