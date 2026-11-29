/**
 * Typed input (architecture §6.2): what `beforeinput` and `input` bring — text at the caret, text
 * over a selection, auto-pairing (§11.3), and the replacements the system makes itself. The editor's
 * side of typing: the DOM, the selection, and the run of typing on the undo stack.
 */

import { backspaceAtStart, deleteAtEnd, deleteSelection, enter } from './blockKeys.ts'
import {
  at,
  type Bookmark,
  bookmarkFromSelection,
  inChrome,
  leafElementAt,
  offsetIn,
  positionAt,
  selectedLeaf,
  textOf,
} from './bookmark.ts'
import { wholeRootAsText } from './caret.ts'
import { commitLanguage } from './events.ts'
import type { Editor } from './mod.ts'
import { expandAtSelection, repaintBlock, scheduleRepaint } from './repaint.ts'
import { markDirty } from './saving.ts'
import { anchorsAround } from './structure.ts'
import { isCloser, pairOf, shouldPair } from './style.ts'
import { beginTyping, closeTyping, noteTypingCaret, redo, undo } from './undo.ts'

export function onBeforeInput(editor: Editor, event: InputEvent) {
  // Where the host owns Enter, Shift+Enter is the editor's Enter.
  const type = editor.hooks.onSubmit && event.inputType === 'insertLineBreak' ? 'insertParagraph' : event.inputType
  const pairAt = editor.pairAt
  editor.pairAt = null
  if (type === 'historyUndo' || type === 'historyRedo') {
    event.preventDefault()
    if (type === 'historyUndo') undo(editor)
    else redo(editor)
    return
  }
  if (type.startsWith('format')) {
    event.preventDefault()
    return
  }
  wholeRootAsText(editor)
  const selection = document.getSelection()
  const range = selection && selection.rangeCount > 0 ? selection.getRangeAt(0) : null
  const leaf = selectedLeaf(editor.root)
  const bookmark = bookmarkFromSelection(editor.root)
  if (!leaf?.dataset.node || !range || !bookmark) {
    event.preventDefault()
    return
  }
  const id = leaf.dataset.node
  if (inChrome(range.startContainer)) {
    // Typing in a block's chrome (a fence's language box) is the box's own; Enter commits it.
    if (type === 'insertParagraph' || type === 'insertLineBreak') {
      event.preventDefault()
      commitLanguage(editor, leaf, 'code')
    } else if (type.startsWith('insertFrom') || type === 'insertParagraph') event.preventDefault()
    return
  }

  if (!range.collapsed) {
    // Every edit over a selection begins by deleting it through the editor (§6.2 step 2).
    event.preventDefault()
    if (type === 'insertText' && event.data?.length === 1 && wrapSelection(editor, event.data)) return
    if (type === 'insertReplacementText') {
      // The system swaps a word it selected first — a spelling suggestion, a phone's autocorrection.
      // The new text rides the event's dataTransfer; with none to read, the word stays as it is.
      const text = event.dataTransfer?.getData('text/plain') || event.data || ''
      if (text.length > 0) replaceSelection(editor, text)
      return
    }
    deleteSelection(editor)
    if (type === 'insertText' && event.data) insertText(editor, event.data)
    else if (type === 'insertParagraph') enter(editor, false, false)
    else if (type === 'insertLineBreak') enter(editor, true, false)
    return
  }
  if (type === 'insertParagraph' || type === 'insertLineBreak') {
    event.preventDefault()
    enter(editor, type === 'insertLineBreak', false)
    return
  }
  if (type === 'insertFromPaste' || type === 'insertFromDrop') {
    // The paste and drop events carry the flavors; nothing reaches the DOM from here.
    event.preventDefault()
    return
  }
  if (type.startsWith('delete')) {
    const backward = type.endsWith('Backward')
    const length = textOf(leaf).length
    if (backward && bookmark.start === 0) {
      event.preventDefault()
      backspaceAtStart(editor)
      return
    }
    if (!backward && bookmark.start >= length) {
      event.preventDefault()
      deleteAtEnd(editor)
      return
    }
    if (backward && removePair(editor, leaf, bookmark.start)) {
      event.preventDefault()
      return
    }
    beginTyping(editor, id, 'delete')
    return
  }
  if (
    type === 'insertText' &&
    event.data &&
    event.data.length === 1 &&
    autoPair(editor, event.data, leaf, bookmark, pairAt)
  ) {
    event.preventDefault()
    return
  }
  beginTyping(editor, id, type === 'insertReplacementText' ? 'replace' : 'add')
}

/**
 * Auto-pairing (§11.3): a closer already there is stepped over (TYP-21); a marker typed between
 * a pair of itself extends it to a double (TYP-24); an opener gets its partner after the caret
 * when the text around it allows (TYP-19, TYP-20). True when the keystroke was handled.
 */
function autoPair(
  editor: Editor,
  ch: string,
  leaf: HTMLElement,
  bookmark: Bookmark,
  pairAt: { id: string; offset: number } | null,
): boolean {
  const id = leaf.dataset.node ?? ''
  const node = editor.doc.getNode(id)
  if (!node?.isInline()) return false
  const text = textOf(leaf)
  const offset = bookmark.start
  if (isCloser(ch) && text[offset] === ch) {
    if ('*_~'.includes(ch) && text[offset - 1] === ch && pairAt?.id === id && pairAt.offset === offset) {
      // `*|*` just paired and another `*`: the pair grows to `**|**`.
      replaceSelectionWith(editor, ch + ch, 1, 1)
      editor.pairAt = { id, offset: offset + 1 }
      return true
    }
    beginTyping(editor, leaf.dataset.node!, 'add')
    const [positionNode, positionOffset] = positionAt(leaf, offset + 1)
    document.getSelection()?.collapse(positionNode, positionOffset)
    expandAtSelection(editor)
    return true
  }
  const partner = pairOf(ch)
  if (!partner || !shouldPair(ch, text, offset)) return false
  replaceSelectionWith(editor, ch + partner, 1, 1)
  editor.pairAt = { id, offset: offset + 1 }
  return true
}

/** Typing an opener over a selection wraps it and keeps the inner text selected (TYP-22). */
function wrapSelection(editor: Editor, ch: string): boolean {
  const partner = pairOf(ch)
  if (!partner) return false
  const selection = document.getSelection()
  const text = selection?.toString() ?? ''
  if (!selection || text.length === 0) return false
  replaceSelectionWith(editor, ch + text + partner, 1, 1 + text.length)
  return true
}

/** Backspace right after an opener whose partner is the next character removes both (TYP-23). */
function removePair(editor: Editor, leaf: HTMLElement, offset: number): boolean {
  const text = textOf(leaf)
  const prev = text[offset - 1]
  if (prev === undefined || pairOf(prev) !== text[offset]) return false
  const node = editor.doc.getNode(leaf.dataset.node ?? '')
  if (!node?.isInline()) return false
  beginTyping(editor, leaf.dataset.node!, 'delete')
  const range = document.createRange()
  const [startNode, startOffset] = positionAt(leaf, offset - 1)
  const [endNode, endOffset] = positionAt(leaf, offset + 1)
  range.setStart(startNode, startOffset)
  range.setEnd(endNode, endOffset)
  range.deleteContents()
  const selection = document.getSelection()
  selection?.removeAllRanges()
  selection?.addRange(range)
  afterDomEdit(editor, leaf)
  return true
}

/** Replaces the selection with `text`, selecting [start, end] of it, as part of the run of typing. */
export function replaceSelectionWith(editor: Editor, text: string, start: number, end: number) {
  const selection = document.getSelection()
  if (!selection || selection.rangeCount === 0) return
  const leaf = selectedLeaf(editor.root)
  if (!leaf?.dataset.node) return
  beginTyping(editor, leaf.dataset.node, 'add')
  const range = selection.getRangeAt(0)
  range.deleteContents()
  const inserted = document.createTextNode(text)
  range.insertNode(inserted)
  selection.removeAllRanges()
  const next = document.createRange()
  next.setStart(inserted, start)
  next.setEnd(inserted, end)
  selection.addRange(next)
  afterDomEdit(editor, leaf)
}

/** What follows any edit the editor made to a block's DOM itself. */
function afterDomEdit(editor: Editor, leaf: HTMLElement) {
  const id = leaf.dataset.node
  if (!id) return
  noteTypingCaret(editor)
  markDirty(editor)
  editor.focusedId = id
  editor.queue.delete(id)
  repaintBlock(editor, id)
  expandAtSelection(editor)
}

/** Inserts text at the caret and repaints its block at once, so the caret lands on real text. */
export function insertText(editor: Editor, text: string, kind = 'add') {
  const selection = document.getSelection()
  if (!selection || selection.rangeCount === 0) return
  const leaf = selectedLeaf(editor.root)
  if (!leaf?.dataset.node) return
  if (kind === 'paste') closeTyping(editor)
  beginTyping(editor, leaf.dataset.node, kind)
  const range = selection.getRangeAt(0)
  range.deleteContents()
  const node = document.createTextNode(text)
  range.insertNode(node)
  range.setStartAfter(node)
  range.collapse(true)
  selection.removeAllRanges()
  selection.addRange(range)
  noteTypingCaret(editor)
  markDirty(editor)
  editor.focusedId = leaf.dataset.node
  editor.queue.delete(leaf.dataset.node)
  repaintBlock(editor, leaf.dataset.node)
  expandAtSelection(editor)
  if (kind === 'paste') closeTyping(editor)
}

export function onInput(editor: Editor) {
  if (editor.destroyed) return
  noteTypingCaret(editor)
  const leaf = selectedLeaf(editor.root)
  editor.refocus(leaf?.dataset.node ?? null)
  if (leaf?.dataset.node) editor.queue.add(leaf.dataset.node)
  else
    for (const element of editor.root.querySelectorAll<HTMLElement>('.end-block[data-node]'))
      editor.queue.add(element.dataset.node!)
  markDirty(editor)
  scheduleRepaint(editor)
}

/**
 * A replacement the system makes over text it selected first. Inside one block the stretch is
 * rewritten where it stands — deleting it first would take the markers around a whole bold word
 * (DEL-21) — as one undo step; across blocks it goes as typing over the selection would.
 */
function replaceSelection(editor: Editor, text: string) {
  const selection = document.getSelection()
  if (!selection || selection.rangeCount === 0) return
  const range = selection.getRangeAt(0)
  const startLeaf = leafElementAt(range.startContainer)
  const endLeaf = leafElementAt(range.endContainer)
  if (!startLeaf?.dataset.node || !editor.root.contains(startLeaf)) return
  if (endLeaf !== startLeaf) {
    deleteSelection(editor)
    insertText(editor, text, 'replace')
    return
  }
  const id = startLeaf.dataset.node
  const from = offsetIn(startLeaf, range.startContainer, range.startOffset)
  const to = offsetIn(startLeaf, range.endContainer, range.endOffset)
  editor.flushAll()
  editor.flush(id)
  const node = editor.doc.getNode(id)
  if (!node) return
  editor.transact(anchorsAround(node), at(id, from, to), () => {
    node.text = node.text.slice(0, from) + text + node.text.slice(to)
    if (node.type === 'table_cell' && node.parent?.parent) node.parent.parent.userText = undefined
    return { caret: at(id, from + text.length) }
  })
}
