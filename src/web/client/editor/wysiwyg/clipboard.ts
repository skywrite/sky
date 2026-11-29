/**
 * The clipboard (architecture §13): copy and cut, paste and drop with their flavors, and files
 * stored beside the document and linked by name. Pasting into the model is `paste.ts`.
 */

import { deleteSelection, removeSelectionModel } from './blockKeys.ts'
import { at, type Bookmark, bookmarkFromSelection, leafElementAt, offsetIn } from './bookmark.ts'
import { renderInline } from './decorate.ts'
import { selectedLeaves } from './format.ts'
import { focusEnd } from './handle.ts'
import { escapeHtml } from './html.ts'
import { htmlToMarkdown, looksLikeMarkdown } from './importer.ts'
import { type InlineNode, lexInline, sourceOf } from './lexer.ts'
import type { Editor } from './mod.ts'
import { MarkdownDocument, type Node } from './model.ts'
import { pasteText } from './paste.ts'
import { contextFor, renderExport } from './render.ts'
import { serializeDocument } from './serializer.ts'
import { anchorsAround } from './structure.ts'

interface PasteTarget {
  start: Node
  startOffset: number
  end: Node
  endOffset: number
  collapsed: boolean
}

/** Copy and cut (CLP-1 … CLP-6): the selection's markdown as text, a clean HTML rendering, and our own marker. */
export function onCopy(editor: Editor, event: ClipboardEvent, cut: boolean) {
  const data = event.clipboardData
  if (!data) return
  if (editor.atom) {
    event.preventDefault()
    data.setData('text/plain', '---')
    data.setData('application/x-sky-markdown', '---')
    data.setData('text/html', '<hr>')
    return
  }
  const copied = selectionMarkdown(editor)
  if (!copied) return
  event.preventDefault()
  data.setData('text/plain', copied.markdown)
  data.setData('text/html', copied.html)
  data.setData('application/x-sky-markdown', copied.markdown)
  if (cut) deleteSelection(editor)
}

/** The markdown and HTML of the selection: the source spanned in one block, whole blocks and partial ends across blocks (CLP-2). */
function selectionMarkdown(editor: Editor): { markdown: string; html: string } | null {
  const selected = selectedLeaves(editor)
  if (!selected || (selected.leaves.length === 1 && selected.start === selected.end)) return null
  const { leaves, start, end } = selected
  if (leaves.length === 1) {
    const leaf = leaves[0]!
    const text = leaf.text.slice(start, end)
    const html = leaf.isInline()
      ? `<p>${renderInline(lexInline(text, editor.context), 'export', editor.context)}</p>`
      : `<pre><code>${escapeHtml(text)}</code></pre>`
    return { markdown: text, html }
  }
  const scratch = new MarkdownDocument()
  const tops: Node[] = []
  for (const leaf of leaves) {
    const top = leaf.topLevel()
    if (top && !tops.includes(top)) tops.push(top)
  }
  for (const top of tops) scratch.root.appendChild(scratch.fromJSON(top.toJSON()))
  const first = scratch.getNode(leaves[0]!.id)
  const last = scratch.getNode(leaves[leaves.length - 1]!.id)
  if (!first || !last) return null
  for (let leaf = first.previousLeaf(); leaf; leaf = first.previousLeaf()) scratch.removeWithEmptyAncestors(leaf)
  for (let leaf = last.nextLeaf(); leaf; leaf = last.nextLeaf()) scratch.removeWithEmptyAncestors(leaf)
  first.text = first.text.slice(start)
  last.text = last.text.slice(0, end)
  const context = contextFor(scratch, editor.state.resolveImage)
  return { markdown: serializeDocument(scratch), html: renderExport(scratch.blocks, context) }
}

export function onPaste(editor: Editor, event: ClipboardEvent) {
  const data = event.clipboardData
  if (!data) return
  event.preventDefault()
  const plainOnly = editor.plainPaste
  editor.plainPaste = false
  if (attachFiles(editor, data)) return
  pasteData(editor, data, plainOnly)
}

/** A drop lands where the pointer is, then pastes (CLP-18). */
export function onDrop(editor: Editor, event: DragEvent) {
  const data = event.dataTransfer
  if (!data) return
  // The page's drop target takes the file, and settles its own drag state.
  if (editor.hooks.onFiles && data.types.includes('Files')) return
  event.preventDefault()
  const range = document.caretRangeFromPoint(event.clientX, event.clientY)
  const leaf = range ? leafElementAt(range.startContainer) : null
  if (range && leaf && editor.root.contains(leaf)) {
    const selection = document.getSelection()
    selection?.removeAllRanges()
    selection?.addRange(range)
  }
  if (attachFiles(editor, data)) return
  pasteData(editor, data, false)
}

/**
 * The flavors in order (CLP-7 … CLP-15): our own markdown, then foreign HTML converted — unless
 * its text already reads as markdown — then plain text.
 */
function pasteData(editor: Editor, data: DataTransfer, plainOnly: boolean) {
  const own = data.getData('application/x-sky-markdown')
  const html = data.getData('text/html')
  const text = data.getData('text/plain')
  let markdown = own
  if (!markdown && html && !plainOnly && !looksLikeMarkdown(text)) markdown = htmlToMarkdown(html)
  if (!markdown) markdown = text
  if (markdown.length > 0) pasteMarkdown(editor, markdown)
}

/**
 * Files pasted or dropped (CLP-16) are copied beside the document through the attach API and
 * linked by name — an image as an image, anything else as a link. True when there were files.
 */
function attachFiles(editor: Editor, data: DataTransfer): boolean {
  const files = [...data.files]
  if (files.length === 0) return false
  if (editor.hooks.onFiles) {
    editor.hooks.onFiles(files)
    return true
  }
  if (!editor.state.attachPath) return false
  void storeFiles(editor, files, editor.state.attachPath)
  return true
}

export async function storeFiles(editor: Editor, files: File[], attachPath: string) {
  for (const file of files) {
    editor.hooks.onStatus('saving', `Copying ${file.name}…`)
    try {
      const response = await fetch(`${attachPath}?name=${encodeURIComponent(file.name)}`, {
        method: 'PUT',
        headers: { 'content-type': file.type || 'application/octet-stream' },
        body: file,
      })
      const body = (await response.json()) as { message?: string; file?: string; day?: string }
      if (!response.ok || !body.file) throw new Error(body.message ?? `Could not copy ${file.name}`)
      if (!editor.root.isConnected) return
      const image = file.type.startsWith('image/')
      const link = `${image ? '!' : ''}[${escapeLinkText(body.file)}](${linkDestination(body.file)})`
      pasteMarkdown(editor, link, { name: body.file, record: body.day !== undefined })
      editor.hooks.onStatus(editor.dirty ? 'dirty' : 'saved', editor.dirty ? 'Unsaved' : 'Saved')
    } catch (error) {
      editor.hooks.onStatus('error', error instanceof Error ? error.message : `Could not copy ${file.name}`)
    }
  }
}

/**
 * Pastes markdown at the caret, replacing any selection first, as one undo step (CLP-19). A
 * stored file's link goes in the same way — at the document's end when the selection has gone
 * meanwhile — and a day document records the file in its frontmatter in the same step.
 */
function pasteMarkdown(editor: Editor, markdown: string, attachment?: { name: string; record: boolean }) {
  const target = selectionTarget(editor) ?? (attachment ? endTarget(editor) : null)
  if (!target) return
  const { start, startOffset, end, endOffset, collapsed } = target
  const cursor: Bookmark = { blockId: start.id, start: startOffset, end: start === end ? endOffset : startOffset }
  const first = editor.doc.root.firstChild
  const anchors = attachment?.record && first ? anchorsAround(first, start, end) : anchorsAround(start, end)
  editor.transact(anchors, cursor, () => {
    let leaf = start
    let caret = startOffset
    if (!collapsed) {
      const landing = removeSelectionModel(editor, start, startOffset, end, endOffset)
      if (!landing) return null
      leaf = landing.leaf
      caret = landing.offset
    }
    const literal = leaf.isInline() && insideCodeSpan(lexInline(leaf.text, editor.context), caret)
    const landed = pasteText(editor.doc, leaf, caret, markdown, literal)
    if (attachment?.record) recordAttachment(editor, attachment.name)
    return { caret: at(landed.leaf.id, landed.offset) }
  })
}

/** The selection as model leaves and offsets, pending repaints applied; null when it is not in the editor. */
function selectionTarget(editor: Editor): PasteTarget | null {
  const selection = document.getSelection()
  if (!selection || selection.rangeCount === 0) return null
  const range = selection.getRangeAt(0)
  const startLeaf = leafElementAt(range.startContainer)
  const endLeaf = leafElementAt(range.endContainer)
  if (!startLeaf?.dataset.node || !endLeaf?.dataset.node) return null
  editor.flushAll()
  const start = editor.doc.getNode(startLeaf.dataset.node)
  const end = editor.doc.getNode(endLeaf.dataset.node)
  if (!start || !end) return null
  return {
    start,
    startOffset: offsetIn(startLeaf, range.startContainer, range.startOffset),
    end,
    endOffset: offsetIn(endLeaf, range.endContainer, range.endOffset),
    collapsed: range.collapsed,
  }
}

/** The end of the document's last leaf. */
function endTarget(editor: Editor): PasteTarget | null {
  editor.flushAll()
  const leaf = editor.doc.root.lastLeaf()
  if (!leaf) return null
  return { start: leaf, startOffset: leaf.text.length, end: leaf, endOffset: leaf.text.length, collapsed: true }
}

/**
 * Records a stored file in the frontmatter's `attachments:` list, the way every capture does,
 * creating the frontmatter when the document has none.
 */
function recordAttachment(editor: Editor, name: string) {
  const entry = `  - { file: "${name.replaceAll('\\', '\\\\').replaceAll('"', '\\"')}" }`
  const first = editor.doc.root.firstChild
  if (first?.type === 'frontmatter') {
    const lines = first.text.length > 0 ? first.text.split('\n') : []
    if (lines.some((line) => line.trim() === entry.trim())) return
    const key = lines.findIndex((line) => /^attachments:\s*(\[\s*\])?\s*$/.test(line))
    if (key === -1) lines.push('attachments:', entry)
    else {
      lines[key] = 'attachments:'
      let end = key + 1
      while (end < lines.length && /^\s*-\s/.test(lines[end]!)) end++
      lines.splice(end, 0, entry)
    }
    first.text = lines.join('\n')
    first.empty = false
    return
  }
  const node = editor.doc.createNode('frontmatter', {
    text: `attachments:\n${entry}`,
    pattern: '---',
    patternEnd: '---',
  })
  node.ahead = 0
  if (first && (first.ahead ?? 0) === 0) first.ahead = 1
  editor.doc.root.prependChild(node)
}

export function insertMarkdown(editor: Editor, markdown: string) {
  editor.root.focus({ preventScroll: true })
  if (!bookmarkFromSelection(editor.root)) focusEnd(editor)
  pasteMarkdown(editor, markdown)
}

/** A file name as a link destination: what would end or break the parentheses percent-encoded. */
function linkDestination(name: string): string {
  return name.replace(/[ ()<>%\\]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase().padStart(2, '0')}`)
}

/** A file name as link text: brackets, backslashes, and the markers that would format it escaped. */
function escapeLinkText(name: string): string {
  return name.replace(/[[\]\\*`]/g, (c) => `\\${c}`)
}

/** Is a source offset inside a code span's content (where a paste stays literal, CLP-10)? */
function insideCodeSpan(nodes: InlineNode[], offset: number): boolean {
  let at = 0
  for (const node of nodes) {
    const length = sourceOf(node).length
    if (node.type === 'code' && offset > at + node.open.length && offset < at + length - node.close.length) return true
    if (node.type === 'emphasis' || node.type === 'link' || node.type === 'underline') {
      const inner = node.type === 'emphasis' ? node.delim.length : node.type === 'link' ? 1 : node.open.length
      if (insideCodeSpan(node.children, offset - at - inner)) return true
    }
    at += length
  }
  return false
}
