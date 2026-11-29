/**
 * Undo and redo on the editor (architecture §9): runs of typing become one step, structural steps
 * are replayed from their snapshots. The stack itself is `history.ts`.
 */

import { at, type Bookmark, bookmarkFromSelection, elementFor, textOf } from './bookmark.ts'
import { noteFrontmatter } from './handle.ts'
import type { Anchors, Command } from './history.ts'
import type { Editor } from './mod.ts'
import type { Node, NodeJson } from './model.ts'
import { expandAtSelection } from './repaint.ts'
import { markDirty } from './saving.ts'
import { syncRange } from './structure.ts'

/** Keystrokes of one kind in one block this close together are one undo step (UND-1). */
const TYPING_WINDOW_MS = 3000

/** Opens or extends the run of typing a keystroke belongs to (§9.3), before the DOM changes. */
export function beginTyping(editor: Editor, id: string, kind: string) {
  const now = Date.now()
  const run = editor.typing
  if (run && (run.id !== id || run.kind !== kind || now - run.at > TYPING_WINDOW_MS)) closeTyping(editor)
  if (editor.typing) {
    editor.typing.at = now
    return
  }
  const element = elementFor(editor.root, id)
  editor.typing = {
    id,
    kind,
    before: { text: element ? textOf(element) : '', cursor: bookmarkFromSelection(editor.root) },
    at: now,
    lastCaret: null,
  }
}

/** The run's caret after an edit; a later caret elsewhere ends the run (UND-1). */
export function noteTypingCaret(editor: Editor) {
  if (editor.typing) editor.typing.lastCaret = bookmarkFromSelection(editor.root)
}

/** Ends the run of typing: what the block reads now is the step's other side. */
export function closeTyping(editor: Editor) {
  const run = editor.typing
  if (!run) return
  editor.typing = null
  // The element still reads the typed text even when a structural step has just replaced the node.
  const element = elementFor(editor.root, run.id)
  if (!element) return
  const text = textOf(element)
  if (text === run.before.text) return
  const selection = bookmarkFromSelection(editor.root)
  const cursor = selection?.blockId === run.id ? selection : at(run.id, text.length)
  editor.history.push({ kind: 'text', id: run.id, before: run.before, after: { text, cursor } })
}

export function undo(editor: Editor) {
  if (editor.composing) return
  closeTyping(editor)
  const command = editor.history.undo()
  if (!command) return
  applyCommand(editor, command, 'before')
}

export function redo(editor: Editor) {
  if (editor.composing) return
  closeTyping(editor)
  const command = editor.history.redo()
  if (!command) return
  applyCommand(editor, command, 'after')
}

function applyCommand(editor: Editor, command: Command, side: 'before' | 'after') {
  applyCommandInner(editor, command, side)
  noteFrontmatter(editor)
}

function applyCommandInner(editor: Editor, command: Command, side: 'before' | 'after') {
  editor.flushAll()
  if (command.kind === 'text') {
    const node = editor.doc.getNode(command.id)
    if (!node) return
    const target = command[side]
    node.text = target.text
    editor.queue.delete(node.id)
    editor.rerenderLeaf(node)
    const cursor = target.cursor ?? at(node.id, target.text.length)
    editor.place(cursor.blockId, cursor.start, cursor.end)
  } else {
    applyRange(editor, command.anchors, command[side], side === 'before' ? command.cursorBefore : command.cursorAfter)
  }
  markDirty(editor)
}

/** The top-level blocks between two anchors, as they are now. */
function nodesBetween(editor: Editor, anchors: Anchors): Node[] {
  const nodes: Node[] = []
  const first = anchors.before ? (editor.doc.getNode(anchors.before)?.after ?? null) : editor.doc.root.firstChild
  for (let node = first; node && node.id !== anchors.after; node = node.after) nodes.push(node)
  return nodes
}

export function snapshot(editor: Editor, anchors: Anchors): NodeJson[] {
  return nodesBetween(editor, anchors).map((node) => node.toJSON())
}

/** Replaces the blocks between two anchors with ones rebuilt from JSON, keeping their ids. */
function applyRange(editor: Editor, anchors: Anchors, json: NodeJson[], cursor: Bookmark | null) {
  for (const node of nodesBetween(editor, anchors)) editor.doc.removeNode(node)
  const beforeNode = anchors.before ? (editor.doc.getNode(anchors.before) ?? null) : null
  const afterNode = anchors.after ? (editor.doc.getNode(anchors.after) ?? null) : null
  let anchor = beforeNode
  for (const entry of json) {
    const node = editor.doc.fromJSON(entry)
    if (anchor) anchor.addAfter(node)
    else if (afterNode) afterNode.addBefore(node)
    else editor.doc.root.appendChild(node)
    anchor = node
  }
  editor.ensureBlock()
  syncRange(editor.root, editor.doc, anchors, editor.context)
  if (cursor && editor.doc.getNode(cursor.blockId)) editor.place(cursor.blockId, cursor.start, cursor.end)
  else expandAtSelection(editor)
}
