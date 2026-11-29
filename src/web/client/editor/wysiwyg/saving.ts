/**
 * Saving and the file on disk: autosave a second after the last edit, the poll for outside
 * changes, the conflict it can find, and a reload that replaces the document as one undo step.
 */

import { fetchSnapshot, saveDocument } from './api.ts'
import { at, type Bookmark, bookmarkFromSelection, textOf } from './bookmark.ts'
import { noteFrontmatter } from './handle.ts'
import type { Anchors } from './history.ts'
import type { Editor } from './mod.ts'
import { parseInto } from './parser.ts'
import { renderDocument } from './render.ts'
import { expandAtSelection, restore, syncTexts } from './repaint.ts'
import { serializeDocument } from './serializer.ts'
import { closeTyping, snapshot } from './undo.ts'

const SAVE_IDLE_MS = 1000
const SAVE_RETRY_MS = 3000

export function markDirty(editor: Editor) {
  if (editor.state.local) {
    // Some structural commands finish updating the model after marking it dirty.
    queueMicrotask(() => {
      if (!editor.destroyed) editor.hooks.onChange?.(editor.content())
    })
  }
  if (!editor.dirty) {
    editor.dirty = true
    editor.hooks.onStatus('dirty', 'Unsaved')
  }
  scheduleSave(editor, SAVE_IDLE_MS)
}

function scheduleSave(editor: Editor, delay: number) {
  if (editor.state.local) return
  clearSaveTimer(editor)
  editor.saveTimer = window.setTimeout(() => {
    editor.saveTimer = null
    void save(editor, false)
  }, delay)
}

export function clearSaveTimer(editor: Editor) {
  if (editor.saveTimer !== null) window.clearTimeout(editor.saveTimer)
  editor.saveTimer = null
}

export async function savePending(editor: Editor): Promise<void> {
  clearSaveTimer(editor)
  if (editor.saveTask) await editor.saveTask
  clearSaveTimer(editor)
  if (editor.dirty) await save(editor, false)
  clearSaveTimer(editor)
  if (editor.conflict) throw new Error('Resolve the changes on disk with Reload or Overwrite, then try Delete again.')
  if (editor.dirty) throw new Error('Your latest edits could not be saved. Try Delete again once they are saved.')
}

export async function save(editor: Editor, force: boolean) {
  if (editor.state.local) {
    editor.hooks.onChange?.(editor.content())
    return
  }
  if (editor.saving) {
    scheduleSave(editor, SAVE_IDLE_MS)
    return
  }
  if (editor.conflict && !force) return
  syncTexts(editor)
  const content = serializeDocument(editor.doc)
  editor.saving = true
  editor.hooks.onStatus('saving', 'Saving…')
  try {
    editor.saveTask = saveDocument(editor.state.apiPath, content, editor.version, force)
    const result = await editor.saveTask
    if (result.status === 'conflict') {
      editor.conflict = true
      editor.hooks.onConflict(true)
      editor.hooks.onStatus('conflict', 'Changed on disk')
      return
    }
    editor.version = result.version
    editor.conflict = false
    editor.hooks.onConflict(false)
    syncTexts(editor)
    if (serializeDocument(editor.doc) === content) {
      editor.dirty = false
      editor.hooks.onStatus('saved', 'Saved')
    } else {
      scheduleSave(editor, SAVE_IDLE_MS)
    }
  } catch (error) {
    editor.hooks.onStatus('error', error instanceof Error ? error.message : 'Could not save')
    if (!editor.destroyed) scheduleSave(editor, SAVE_RETRY_MS)
  } finally {
    editor.saving = false
    editor.saveTask = null
  }
}

export async function poll(editor: Editor) {
  if (editor.destroyed || editor.saving) return
  try {
    const snapshot = await fetchSnapshot(editor.state.apiPath, true)
    if (editor.destroyed || snapshot.version === editor.version) return
    if (editor.dirty) {
      if (!editor.conflict) {
        editor.conflict = true
        editor.hooks.onConflict(true)
        editor.hooks.onStatus('conflict', 'Changed on disk')
      }
      return
    }
    await reloadFromDisk(editor, 'Reloaded disk version')
  } catch {
    // The next tick tries again.
  }
}

/** Shows the file as it is on disk, keeping the caret in the same block where possible (MODE-5). */
export async function reloadFromDisk(editor: Editor, status: string) {
  if (editor.state.local) return
  const snapshot = await fetchSnapshot(editor.state.apiPath, false)
  if (editor.destroyed) return
  replaceDocument(editor, snapshot.content ?? '', snapshot.version)
  editor.dirty = false
  editor.conflict = false
  clearSaveTimer(editor)
  editor.hooks.onConflict(false)
  editor.hooks.onStatus('saved', status)
}

/** The whole document replaced from new content — one undo step (UND-7). */
function replaceDocument(editor: Editor, content: string, version: number) {
  closeTyping(editor)
  const bookmark = bookmarkFromSelection(editor.root)
  const index = bookmark ? leafIndex(editor, bookmark.blockId) : -1
  const anchors: Anchors = { before: null, after: null }
  const before = snapshot(editor, anchors)
  editor.queue.clear()
  editor.temporary = null
  parseInto(editor.doc, content)
  editor.version = version
  editor.ensureBlock()
  editor.root.innerHTML = renderDocument(editor.doc, editor.context)
  editor.applyBusyMode()
  noteFrontmatter(editor)
  let cursor: Bookmark | null = null
  if (bookmark && index >= 0) {
    const leaves = editor.root.querySelectorAll<HTMLElement>('.end-block[data-node]')
    const leaf = leaves[Math.min(index, leaves.length - 1)]
    if (leaf?.dataset.node) {
      const offset = Math.min(bookmark.start, textOf(leaf).length)
      cursor = at(leaf.dataset.node, offset)
      restore(editor, cursor)
    }
  }
  editor.history.push({
    kind: 'range',
    anchors,
    before,
    after: snapshot(editor, anchors),
    cursorBefore: bookmark,
    cursorAfter: cursor,
  })
  expandAtSelection(editor)
}

function leafIndex(editor: Editor, id: string): number {
  const leaves = [...editor.root.querySelectorAll<HTMLElement>('.end-block[data-node]')]
  return leaves.findIndex((leaf) => leaf.dataset.node === id)
}
