/**
 * Repaint and expand (architecture §6): a changed block is re-lexed and its HTML swapped only when
 * the rendering differs, the caret goes back by character offset, and the syntax of the construct
 * under the caret is revealed (§6.5).
 */

import {
  type Bookmark,
  bookmarkFromSelection,
  elementFor,
  leafElementAt,
  rangeFromBookmark,
  selectRange,
  textOf,
} from './bookmark.ts'
import { highlightLanguage } from './highlight.ts'
import type { Editor } from './mod.ts'
import { looksLikeAttr, renderFenceInner, renderInlineContent, renderVerbatimContent } from './render.ts'
import { anchorsAround, commitBlock, convertImmediate } from './structure.ts'
import { ensureTableTools } from './tableKeys.ts'

const REPAINT_MS = 200
/** Busy mode (§15, MODE-4): a very large document repaints slower. */
const BUSY_REPAINT_MS = 500

export function scheduleRepaint(editor: Editor) {
  if (editor.repaintTimer !== null) return
  editor.repaintTimer = window.setTimeout(
    () => {
      editor.repaintTimer = null
      if (editor.composing || editor.mouseDown) {
        scheduleRepaint(editor)
        return
      }
      repaint(editor)
    },
    editor.busy ? BUSY_REPAINT_MS : REPAINT_MS,
  )
}

function repaint(editor: Editor) {
  for (const id of editor.queue) repaintBlock(editor, id)
  editor.queue.clear()
  expandAtSelection(editor)
}

/** Reads every queued block's text into the model without touching the DOM (before a save). */
export function syncTexts(editor: Editor) {
  for (const id of editor.queue) {
    const element = elementFor(editor.root, id)
    const node = editor.doc.getNode(id)
    if (element && node) node.text = textOf(element)
  }
}

export function repaintBlock(editor: Editor, id: string) {
  const element = elementFor(editor.root, id)
  const node = editor.doc.getNode(id)
  if (!element || !node) return
  const text = textOf(element)
  const changed = text !== node.text
  node.text = text
  if (!changed) return
  if (node.type === 'table_cell' && node.parent?.parent) node.parent.parent.userText = undefined
  if (!node.isInline()) {
    // A verbatim block keeps its DOM — except that a fence with a known language re-colors
    // (FEN-1), and a trailing newline needs a line box to sit on.
    const colored = node.type === 'fence' && highlightLanguage(node.lang) !== null
    if (colored || text.endsWith('\n') || text.length === 0) {
      const bookmark = editor.focusedId === id ? bookmarkFromSelection(editor.root) : null
      element.innerHTML = node.type === 'fence' ? renderFenceInner(node) : renderVerbatimContent(text)
      if (bookmark && bookmark.blockId === id) restore(editor, bookmark)
    }
    return
  }
  const bookmark = editor.focusedId === id ? bookmarkFromSelection(editor.root) : null
  if (node.type === 'paragraph') {
    // A list, quote or task marker on the caret's line converts the block at once (§8.2).
    const top = node.topLevel()
    const anchors = anchorsAround(...(top?.before ? [top.before, node] : [node]))
    const converted = editor.transact(anchors, bookmark, () => {
      const transition = convertImmediate(editor.doc, node, bookmark)
      return transition ? { caret: transition.bookmark } : null
    })
    if (converted) return
  }
  const html = renderInlineContent(node, editor.context)
  const looksLike = looksLikeAttr(node).replace(/^ data-looks-like="|"$/g, '')
  if (looksLike.length > 0) element.dataset.looksLike = looksLike
  else delete element.dataset.looksLike
  if (normalizeHtml(element.innerHTML) === normalizeHtml(html)) return
  element.innerHTML = html
  if (bookmark && bookmark.blockId === id) restore(editor, bookmark)
}

export function restore(editor: Editor, bookmark: Bookmark) {
  const range = rangeFromBookmark(editor.root, bookmark)
  if (!range) return
  // Keys go to the focused editing host: when a re-render took it away, the root takes over — or,
  // in busy mode, the block itself.
  if (editor.busy) {
    const leaf = elementFor(editor.root, bookmark.blockId)
    if (leaf && leaf.dataset.type !== 'table_cell') {
      editor.hostBlock(editor.focusedId === bookmark.blockId ? null : editor.focusedId, bookmark.blockId)
      if (leaf.getAttribute('contenteditable') !== 'true') leaf.contentEditable = 'true'
      if (document.activeElement !== leaf) leaf.focus({ preventScroll: true })
    }
    selectRange(range)
    return
  }
  const active = document.activeElement
  if (active !== editor.root && !editor.root.contains(active)) editor.root.focus({ preventScroll: true })
  selectRange(range)
}

export function scheduleExpand(editor: Editor) {
  if (editor.expandFrame !== null) return
  editor.expandFrame = window.requestAnimationFrame(() => {
    editor.expandFrame = null
    expandAtSelection(editor)
  })
}

export function expandAtSelection(editor: Editor) {
  for (const element of editor.expanded) element.classList.remove('expanded')
  editor.expanded = []
  for (const element of editor.root.querySelectorAll('.focused-block')) element.classList.remove('focused-block')
  const selection = document.getSelection()
  if (!selection || selection.rangeCount === 0) return
  const range = selection.getRangeAt(0)
  const leaf = leafElementAt(range.startContainer)
  ensureTableTools(editor, leaf && editor.root.contains(leaf) ? leaf : null)
  if (!leaf || !editor.root.contains(leaf)) return
  leaf.classList.add('focused-block')
  if (commitOnLeavingMarker(editor, leaf)) return
  const wrappers = new Set<Element>()
  const start = wrapperAt(range.startContainer, range.startOffset)
  if (start) wrappers.add(climb(start))
  if (!range.collapsed) {
    const end = wrapperAt(range.endContainer, range.endOffset)
    if (end) wrappers.add(climb(end))
  }
  for (const wrapper of wrappers) {
    wrapper.classList.add('expanded')
    editor.expanded.push(wrapper)
  }
}

/**
 * A previewed heading commits once the caret, having sat at the end of its marker, moves past
 * it — so `## T` is a heading as soon as the T is typed (§6.5 step 6). True when it committed.
 */
function commitOnLeavingMarker(editor: Editor, leaf: HTMLElement): boolean {
  const id = leaf.dataset.node
  const looksLike = leaf.dataset.looksLike ?? ''
  const marker = leaf.querySelector('.block-syntax')
  if (!id || !marker || !/^h[1-6]$/.test(looksLike)) {
    if (editor.armed && (!id || editor.armed !== id || !marker)) editor.armed = null
    return false
  }
  const bookmark = bookmarkFromSelection(editor.root)
  if (!bookmark || bookmark.blockId !== id) return false
  const markerLength = marker.textContent?.length ?? 0
  if (bookmark.start === markerLength && bookmark.start === bookmark.end) {
    editor.armed = id
    return false
  }
  if (editor.armed !== id || bookmark.start <= markerLength) return false
  editor.armed = null
  const node = editor.doc.getNode(id)
  if (!node) return false
  // The model must hold what the block reads now, not what its last repaint saw.
  editor.flush(id)
  const cursor = bookmarkFromSelection(editor.root) ?? bookmark
  return editor.transact(anchorsAround(node), cursor, () => {
    const transition = commitBlock(editor.doc, node, cursor)
    return transition ? { caret: transition.bookmark } : null
  })
}

/** Rendering that is the same up to what the browser and the expand step add. */
function normalizeHtml(html: string): string {
  return html
    .replace(/ class="([^"]*)"/g, (_, classes: string) => {
      const kept = classes
        .split(' ')
        .filter((name) => name !== 'expanded' && name.length > 0)
        .join(' ')
      return kept.length > 0 ? ` class="${kept}"` : ''
    })
    .replace(/<br>$/, '')
}

/** The inline wrapper holding a DOM position. */
function wrapperAt(container: globalThis.Node, offset: number): Element | null {
  if (container.nodeType === globalThis.Node.TEXT_NODE) {
    return container.parentElement?.closest('[data-inline]') ?? null
  }
  const child = container.childNodes[offset - 1] ?? container.childNodes[offset] ?? null
  const element = child instanceof Element ? child : child?.parentElement
  return element?.closest('[data-inline]') ?? null
}

/** Climbs while the wrapper is the only inline child of its parent wrapper, so `[**text**](url)` expands whole. */
function climb(wrapper: Element): Element {
  let current = wrapper
  for (;;) {
    const parent = current.parentElement?.closest('[data-inline]')
    if (!parent) return current
    const inlineChildren = [...parent.querySelectorAll('[data-inline]')].filter(
      (candidate) => candidate.parentElement?.closest('[data-inline]') === parent,
    )
    if (inlineChildren.length !== 1) return current
    current = parent
  }
}
