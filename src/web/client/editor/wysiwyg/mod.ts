/**
 * The editor (architecture §6): one contenteditable root holding the rendered document. The
 * browser does the typing; the editor learns which block changed, re-lexes it 200 ms later, swaps
 * the block's HTML only when the rendering differs, puts the caret back by character offset, and
 * reveals the syntax of the construct under the caret. Structure — Enter, Backspace and Delete at
 * block edges, selections across blocks, Tab — is the editor's own (§8), each step a command on
 * its own undo stack (§9). Saves go out a second after the last edit; the file on disk is polled
 * for outside changes.
 *
 * This file is the public API, the setup, and the steps every part shares. Each job lives in a
 * file beside it, as functions that take the editor: typing, blockKeys, events, caret, undo,
 * tableKeys, clipboard, format, repaint, saving, handle.
 */

import { attachProofreading } from '../proofread/proofread.ts'
import { saveDocument } from './api.ts'
import { type Bookmark, bookmarkFromSelection, elementFor, leafElementAt, selectedLeaf } from './bookmark.ts'
import { onSelectionChange } from './caret.ts'
import { insertMarkdown, onCopy, onDrop, onPaste, storeFiles } from './clipboard.ts'
import type { BlockInsert } from './commands.ts'
import { commitLanguage, onChange, onClick, onFocus, onKeyDown, onMouseDown, setIslandsEditable } from './events.ts'
import { format } from './format.ts'
import {
  focusEnd,
  focusStart,
  frontmatterText,
  noteFrontmatter,
  reachable,
  replaceText,
  selectText,
  setFrontmatter,
} from './handle.ts'
import { type Anchors, History } from './history.ts'
import { MarkdownDocument, type Node } from './model.ts'
import { parseDocument } from './parser.ts'
import {
  contextFor,
  looksLikeAttr,
  type RenderContext,
  renderDocument,
  renderFenceInner,
  renderInlineContent,
  renderVerbatimContent,
} from './render.ts'
import { expandAtSelection, repaintBlock, restore, scheduleExpand } from './repaint.ts'
import { clearSaveTimer, markDirty, poll, reloadFromDisk, save, savePending } from './saving.ts'
import { serializeDocument } from './serializer.ts'
import { anchorsAround, commitBlock, storeVerbatim, syncRange } from './structure.ts'
import { onBeforeInput, onInput } from './typing.ts'
import { closeTyping, snapshot } from './undo.ts'

export interface EditorState {
  /** The content API for the file: GET for version/content, PUT to save. */
  apiPath: string
  /** The attach API for the file: PUT a file's bytes with `?name=` to store it beside the document (CLP-16). */
  attachPath?: string
  content: string
  version: number
  resolveImage?: (src: string) => string
  /** The front matter belongs to the properties panel: its block is not rendered, its text goes through the handle. */
  hideFrontmatter?: boolean
  /** The host owns Save; no file API, polling, or autosave in this mode. */
  local?: boolean
  /**
   * A source ending in a blank line opens with an empty paragraph after its last block, so writing
   * starts under it — a composer's quoted passage with room left for the reply.
   */
  roomBelow?: boolean
}

export type EditorStatusKind = 'saved' | 'dirty' | 'saving' | 'conflict' | 'error'

export interface EditorHooks {
  /** Current Markdown after local edits, without waiting for a disk save. */
  onChange?(content: string): void
  onStatus(kind: EditorStatusKind, text: string): void
  onConflict(visible: boolean): void
  /** The front matter text changed by any path but the handle — undo, a reload, typing `---`; null when the block is gone. */
  onFrontmatter?(text: string | null): void
  /** The caret tried to leave the document upward — Up or Left at its start — and there is nothing above but the panel. */
  onReachTop?(): void
  /**
   * Enter belongs to the host, which sends what was written — a chat's composer. Shift+Enter is
   * then the editor's Enter: a new paragraph, the next list item, a line in a fence.
   */
  onSubmit?(): void
  /** Files pasted in go to the host — a chat's clips; a file dropped is left to the page around the editor. */
  onFiles?(files: File[]): void
}

export type EditorFormat =
  | 'bold'
  | 'italic'
  | 'strike'
  | 'code'
  | 'link'
  | 'heading'
  | 'heading1'
  | 'heading2'
  | 'heading3'
  | 'paragraph'
  | 'bullets'
  | 'numbers'
  | 'tasks'
  | 'quote'
  | BlockInsert
  | 'undo'
  | 'redo'

/** A stretch of one block's markdown: offsets count every character, hidden syntax included. */
export interface TextSpan {
  blockId: string
  start: number
  end: number
}

/** A stretch to rewrite, with what it reads now: one whose block changed since is skipped. */
export interface TextEdit extends TextSpan {
  expect: string
}

export interface EditorHandle {
  content(): string
  format(command: EditorFormat): void
  /** Drop local changes and show the file as it is on disk. */
  reload(): void
  /** Save over a file that changed on disk. */
  overwrite(): void
  /** The front matter body (between the `---` lines), or null when the document has none. */
  frontmatter(): string | null
  /** Sets the front matter body as one undo step; null removes the block. */
  setFrontmatter(text: string | null): void
  /** Puts the caret at the start of the first block the panel does not own. */
  focusStart(): void
  /** Puts the caret after the last character of the last block. */
  focusEnd(): void
  /** Rewrites stretches of text as one undo step, leaving the caret alone; how many were rewritten. */
  replaceText(edits: TextEdit[], text: string): number
  /** Selects a stretch of a block and gives the editor the keys. */
  selectText(span: TextSpan): void
  /** Writes markdown at the caret, over any selection, as one undo step — a link a host picked. */
  insertMarkdown(markdown: string): void
  /** Copies files beside the document through `attachPath` and links them at the caret, as a paste does. */
  attach(files: File[], attachPath: string): void
  /** Finish pending saves before the host stops editing and moves the file to the Trash. */
  savePending(): Promise<void>
  destroy(): void
}

/** Busy mode (§15, MODE-4): documents this large keep one block editable at a time. */
const BUSY_LEAVES = 1500
const BUSY_HTML_LENGTH = 400_000
const POLL_MS = 4000

export function mountEditor(root: HTMLElement, state: EditorState, hooks: EditorHooks): EditorHandle {
  const editor = new Editor(root, state, hooks)
  // Every input the editor is mounted in is proofread: spelling marks and their fixes (../proofread).
  const proofreading = attachProofreading(root, {
    replaceText: (edits, text) => replaceText(editor, edits, text),
    selectText: (span) => selectText(editor, span),
  })
  return {
    content: () => editor.content(),
    format: (command) => format(editor, command),
    reload: () => void reloadFromDisk(editor, 'Reloaded disk version'),
    overwrite: () => void save(editor, true),
    frontmatter: () => frontmatterText(editor),
    setFrontmatter: (text) => setFrontmatter(editor, text),
    focusStart: () => focusStart(editor),
    focusEnd: () => focusEnd(editor),
    replaceText: (edits, text) => replaceText(editor, edits, text),
    selectText: (span) => selectText(editor, span),
    insertMarkdown: (markdown) => insertMarkdown(editor, markdown),
    attach: (files, attachPath) => void storeFiles(editor, files, attachPath),
    savePending: () => savePending(editor),
    destroy: () => {
      proofreading.detach()
      editor.destroy()
    },
  }
}

type Listener = { target: EventTarget; type: string; handler: EventListener }

/** What a structural step reports: nothing happened, or where the caret goes. */
type Outcome = { caret: Bookmark | null } | null

interface TypingRun {
  id: string
  kind: string
  before: { text: string; cursor: Bookmark | null }
  at: number
  /** Where the run last left the caret; a caret found elsewhere ends the run. */
  lastCaret: Bookmark | null
}

class Editor {
  readonly doc: MarkdownDocument
  context: RenderContext
  /** What the panel was last told the front matter is */
  lastFrontmatter: string | null | undefined
  version: number
  dirty = false
  saving = false
  saveTask: ReturnType<typeof saveDocument> | null = null
  conflict = false
  destroyed = false
  composing = false
  mouseDown = false
  focusedId: string | null = null
  /** A paragraph whose caret sat at the end of its previewed heading marker (§6.5 step 6). */
  armed: string | null = null
  /** The paragraph a click below the document made; it goes if left empty (NAV-13). */
  temporary: string | null = null
  /** The rule selected as a whole, if any (ATOM). */
  atom: string | null = null
  /** The x a run of Up/Down keeps aiming for (NAV-4). */
  goalX: number | null = null
  /** Where an empty pair was just inserted, so another marker there grows it (TYP-24). */
  pairAt: { id: string; offset: number } | null = null
  /** Cmd+Shift+V: the next paste ignores the HTML flavor (CLP-15). */
  plainPaste = false
  /** A very large document: only the focused block is an editing host (§15). */
  busy = false
  expanded: Element[] = []
  readonly queue = new Set<string>()
  readonly history = new History()
  typing: TypingRun | null = null
  repaintTimer: number | null = null
  saveTimer: number | null = null
  expandFrame: number | null = null
  readonly pollTimer: number | null
  readonly listeners: Listener[] = []

  constructor(
    readonly root: HTMLElement,
    readonly state: EditorState,
    readonly hooks: EditorHooks,
  ) {
    this.doc = parseDocument(state.content)
    this.context = contextFor(this.doc, state.resolveImage, state.hideFrontmatter === true)
    this.version = state.version
    this.ensureBlock()
    if (state.roomBelow) this.leaveRoomBelow(state.content)
    root.innerHTML = renderDocument(this.doc, this.context)
    root.contentEditable = 'true'
    this.applyBusyMode()
    root.setAttribute('role', 'textbox')
    root.setAttribute('aria-multiline', 'true')
    root.spellcheck = true

    this.listen(root, 'beforeinput', (event) => onBeforeInput(this, event as InputEvent))
    this.listen(root, 'input', () => onInput(this))
    this.listen(root, 'keydown', (event) => onKeyDown(this, event as KeyboardEvent))
    this.listen(root, 'compositionstart', () => {
      this.composing = true
    })
    this.listen(root, 'compositionend', () => {
      this.composing = false
      onInput(this)
    })
    this.listen(root, 'mousedown', (event) => onMouseDown(this, event as MouseEvent))
    this.listen(document, 'mouseup', () => {
      this.mouseDown = false
      setIslandsEditable(this, false)
      scheduleExpand(this)
    })
    this.listen(document, 'selectionchange', () => onSelectionChange(this))
    this.listen(root, 'click', (event) => onClick(this, event as MouseEvent))
    this.listen(root, 'focus', () => onFocus(this))
    this.listen(root, 'copy', (event) => onCopy(this, event as ClipboardEvent, false))
    this.listen(root, 'cut', (event) => onCopy(this, event as ClipboardEvent, true))
    this.listen(root, 'paste', (event) => onPaste(this, event as ClipboardEvent))
    this.listen(root, 'dragstart', (event) => event.preventDefault())
    this.listen(root, 'drop', (event) => onDrop(this, event as DragEvent))
    this.listen(root, 'focusout', (event) => {
      const target = event.target
      const leaf = target instanceof Element ? leafElementAt(target) : null
      if (leaf && target instanceof Element && target.closest('.fence-lang')) commitLanguage(this, leaf, 'stay')
    })
    this.listen(root, 'change', (event) => onChange(this, event))
    this.pollTimer = state.local ? null : window.setInterval(() => void poll(this), POLL_MS)
    hooks.onStatus('saved', 'Saved')
  }

  listen(target: EventTarget, type: string, handler: EventListener) {
    target.addEventListener(type, handler)
    this.listeners.push({ target, type, handler })
  }

  leaveRoomBelow(source: string) {
    if (!/\n[ \t]*\n\s*$/.test(source)) return
    const last = this.doc.root.lastChild
    if (last?.type === 'paragraph' && last.text.length === 0) return
    this.doc.root.appendChild(this.doc.createNode('paragraph'))
  }

  /** A document is never without a block to type into (TYP-34). */
  ensureBlock() {
    if (this.doc.blocks.some((block) => block.type !== 'frontmatter')) return
    this.doc.root.appendChild(this.doc.createNode('paragraph'))
  }

  // --- focus: the block the caret is in ----------------------------------------------------------

  /** The focused block changed: the one left is stored and committed (§6.2 step 0). */
  refocus(id: string | null) {
    if (id === this.focusedId) return
    const previous = this.focusedId
    this.focusedId = id
    this.armed = null
    if (this.typing && this.typing.id !== id) closeTyping(this)
    if (this.busy) this.hostBlock(previous, id)
    if (previous) this.leaveBlock(previous)
  }

  /** Busy mode: the block the caret is in becomes the editing host, the one it left stops being one. */
  hostBlock(previous: string | null, id: string | null) {
    const before = previous ? elementFor(this.root, previous) : null
    if (before && before.getAttribute('contenteditable') === 'true' && before.dataset.type !== 'table_cell') {
      before.removeAttribute('contenteditable')
    }
    const leaf = id ? elementFor(this.root, id) : null
    if (leaf && leaf.getAttribute('contenteditable') !== 'true') {
      leaf.contentEditable = 'true'
      leaf.focus({ preventScroll: true })
    }
  }

  /** Measures the document and switches busy mode on or off (§15). */
  applyBusyMode() {
    const leaves = this.root.querySelectorAll('.end-block').length
    const busy = leaves > BUSY_LEAVES || this.root.innerHTML.length > BUSY_HTML_LENGTH
    if (busy === this.busy) return
    this.busy = busy
    this.root.contentEditable = busy ? 'false' : 'true'
    if (!busy) {
      for (const leaf of this.root.querySelectorAll<HTMLElement>('.end-block[contenteditable="true"]')) {
        if (leaf.dataset.type !== 'table_cell') leaf.removeAttribute('contenteditable')
      }
    } else if (this.focusedId) this.hostBlock(null, this.focusedId)
  }

  /** Refocus (§6.4): the block the caret left is stored, then its type committed. */
  leaveBlock(id: string) {
    const node = this.doc.getNode(id)
    if (!node || !elementFor(this.root, id)) return
    this.queue.delete(id)
    repaintBlock(this, id)
    if (!this.doc.getNode(id)) return
    if (id === this.temporary) {
      this.temporary = null
      if (node.type === 'paragraph' && node.text.length === 0) {
        const anchors = anchorsAround(node)
        this.doc.removeNode(node)
        syncRange(this.root, this.doc, anchors, this.context)
        return
      }
    }
    this.transact(anchorsAround(node), null, () => {
      const transition = node.isVerbatim() ? storeVerbatim(this.doc, node) : commitBlock(this.doc, node, null)
      return transition ? { caret: null } : null
    })
  }

  // --- the steps every part shares (§8, §9.2) --------------------------------------------------

  /** The model's text for a block is the DOM's before any structural step. */
  flush(id: string) {
    this.queue.delete(id)
    repaintBlock(this, id)
  }

  /** Every pending block: a structural re-render draws from the model, which must be current. */
  flushAll() {
    for (const id of Array.from(this.queue)) this.flush(id)
  }

  /** The leaf under the caret with its model node, after flushing everything pending. */
  current(): { node: Node; bookmark: Bookmark } | null {
    const leaf = selectedLeaf(this.root)
    if (!leaf?.dataset.node) return null
    this.flushAll()
    this.flush(leaf.dataset.node)
    const bookmark = bookmarkFromSelection(this.root)
    const node = bookmark ? this.doc.getNode(bookmark.blockId) : undefined
    return node && bookmark ? { node, bookmark } : null
  }

  /** Puts the caret at an offset in a leaf and makes that leaf the focused block. */
  place(id: string, offset: number, end = offset) {
    // The panel's front matter takes the caret through the panel, not the document.
    const node = this.doc.getNode(id)
    if (node && !reachable(this, node)) {
      this.hooks.onReachTop?.()
      return
    }
    this.focusedId = id
    this.armed = null
    restore(this, { blockId: id, start: offset, end })
    expandAtSelection(this)
  }

  rerenderLeaf(node: Node) {
    const element = elementFor(this.root, node.id)
    if (!element) return
    if (node.isInline()) {
      element.innerHTML = renderInlineContent(node, this.context)
      const looksLike = looksLikeAttr(node).replace(/^ data-looks-like="|"$/g, '')
      if (looksLike.length > 0) element.dataset.looksLike = looksLike
      else delete element.dataset.looksLike
    } else {
      element.innerHTML = node.type === 'fence' ? renderFenceInner(node) : renderVerbatimContent(node.text)
    }
  }

  /**
   * A structural step (§9.2): the run of typing closes, the model changes inside `mutate`, the
   * top-level blocks between the anchors re-render, the caret lands, and one command holding
   * both sides is recorded. False when nothing changed.
   */
  transact(anchors: Anchors, cursorBefore: Bookmark | null, mutate: () => Outcome): boolean {
    const before = snapshot(this, anchors)
    const outcome = mutate()
    if (!outcome) return false
    // The run of typing so far is its own step, recorded before this one; the DOM still reads as it did.
    closeTyping(this)
    const after = snapshot(this, anchors)
    syncRange(this.root, this.doc, anchors, this.context)
    if (outcome.caret) this.place(outcome.caret.blockId, outcome.caret.start, outcome.caret.end)
    this.history.push({ kind: 'range', anchors, before, after, cursorBefore, cursorAfter: outcome.caret })
    markDirty(this)
    noteFrontmatter(this)
    return true
  }

  // --- the document as markdown, and the end ---------------------------------------------------

  content(): string {
    // Flush through the normal repaint path so reading a draft cannot suppress re-lexing.
    this.flushAll()
    return serializeDocument(this.doc)
  }

  destroy() {
    if (this.destroyed) return
    this.destroyed = true
    if (this.pollTimer !== null) window.clearInterval(this.pollTimer)
    if (this.repaintTimer !== null) window.clearTimeout(this.repaintTimer)
    if (this.expandFrame !== null) window.cancelAnimationFrame(this.expandFrame)
    clearSaveTimer(this)
    for (const { target, type, handler } of this.listeners) target.removeEventListener(type, handler)
    if (!this.state.local && this.dirty && !this.conflict && !this.saving) void save(this, false)
  }
}

export type { Editor }
