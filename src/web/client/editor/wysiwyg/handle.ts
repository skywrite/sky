/**
 * What a host asks of the editor beyond typing: the front matter when the properties panel owns
 * it, find and replace, and where the caret goes on focus.
 */

import type { Anchors } from './history.ts'
import type { Editor, TextEdit, TextSpan } from './mod.ts'
import type { Node } from './model.ts'
import { anchorsAround } from './structure.ts'

/** The front matter node, when the document has one — always the first block. */
function frontmatterNode(editor: Editor): Node | null {
  const first = editor.doc.root.firstChild
  return first?.type === 'frontmatter' ? first : null
}

export function frontmatterText(editor: Editor): string | null {
  editor.flushAll()
  return frontmatterNode(editor)?.text ?? null
}

/** Tells the panel when the front matter changed under it — an undo, a reload, `---` typed. */
export function noteFrontmatter(editor: Editor) {
  const text = frontmatterNode(editor)?.text ?? null
  if (text === editor.lastFrontmatter) return
  editor.lastFrontmatter = text
  editor.hooks.onFrontmatter?.(text)
}

/** A leaf the caret may go to: the front matter is off limits while the panel shows it. */
export function reachable(editor: Editor, leaf: Node | null | undefined): Node | null {
  if (!leaf) return null
  return leaf.type === 'frontmatter' && editor.state.hideFrontmatter ? null : leaf
}

/** The caret at the start of the first block that is not the panel's front matter. */
export function focusStart(editor: Editor) {
  editor.flushAll()
  let leaf: Node | null = editor.doc.root.firstLeaf()
  while (leaf && !reachable(editor, leaf)) leaf = leaf.nextLeaf()
  if (!leaf) return
  editor.root.focus({ preventScroll: true })
  editor.place(leaf.id, 0)
}

export function focusEnd(editor: Editor) {
  editor.flushAll()
  let leaf: Node | null = editor.doc.root.lastLeaf()
  while (leaf && !reachable(editor, leaf)) leaf = leaf.previousLeaf()
  if (!leaf) return
  editor.root.focus({ preventScroll: true })
  editor.place(leaf.id, leaf.text.length)
}

/** Sets the front matter body from the panel: one undo step, the block created or removed as needed. */
export function setFrontmatter(editor: Editor, text: string | null) {
  editor.flushAll()
  const node = frontmatterNode(editor)
  if ((node?.text ?? null) === text) return
  const first = editor.doc.root.firstChild
  const anchors: Anchors = { before: null, after: (node ? node.after?.id : first?.id) ?? null }
  editor.lastFrontmatter = text
  editor.transact(anchors, null, () => {
    if (text === null) {
      if (node) editor.doc.removeNode(node)
      editor.ensureBlock()
      return { caret: null }
    }
    if (node) {
      node.text = text
      node.empty = text.length === 0
      return { caret: null }
    }
    const created = editor.doc.createNode('frontmatter', { text, pattern: '---', patternEnd: '---' })
    created.ahead = 0
    created.empty = text.length === 0
    if (first && (first.ahead ?? 0) === 0) first.ahead = 1
    editor.doc.root.prependChild(created)
    return { caret: null }
  })
}

/**
 * Rewrites stretches of block text as one step on the undo stack. The caret stays where it was:
 * the keys belong to the find box that asked.
 */
export function replaceText(editor: Editor, edits: TextEdit[], text: string): number {
  editor.flushAll()
  const order = new Map<string, number>()
  for (const [index, leaf] of [...editor.root.querySelectorAll<HTMLElement>('.end-block[data-node]')].entries())
    order.set(leaf.dataset.node!, index)
  const byBlock = new Map<string, TextEdit[]>()
  for (const edit of edits) {
    if (editor.doc.getNode(edit.blockId)?.text.slice(edit.start, edit.end) !== edit.expect) continue
    byBlock.set(edit.blockId, [...(byBlock.get(edit.blockId) ?? []), edit])
  }
  const nodes = [...byBlock.keys()]
    .map((id) => editor.doc.getNode(id))
    .filter((node): node is Node => node !== undefined)
    .sort((a, b) => (order.get(a.id) ?? 0) - (order.get(b.id) ?? 0))
  if (nodes.length === 0) return 0
  let count = 0
  editor.transact(anchorsAround(...nodes), null, () => {
    for (const node of nodes) {
      // From the end, so the offsets still to come hold; a stretch overlapping one already done is skipped.
      let value = node.text
      let limit = value.length
      for (const edit of byBlock.get(node.id)!.sort((a, b) => b.start - a.start)) {
        if (edit.end > limit) continue
        value = value.slice(0, edit.start) + text + value.slice(edit.end)
        limit = edit.start
        count++
      }
      node.text = value
      if (node.type === 'table_cell' && node.parent?.parent) node.parent.parent.userText = undefined
    }
    return count > 0 ? { caret: null } : null
  })
  return count
}

export function selectText(editor: Editor, span: TextSpan) {
  if (!editor.doc.getNode(span.blockId)) return
  editor.place(span.blockId, span.start, span.end)
}
