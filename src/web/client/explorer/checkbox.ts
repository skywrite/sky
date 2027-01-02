/**
 * Read-mode Markdown task checkboxes for Explorer: toggles a single GFM task list item
 * directly on disk using Sky's lossless markdown parser/serializer and optimistic versioned PUT.
 */

import type { Node } from '../editor/wysiwyg/model.ts'
import { parseDocument } from '../editor/wysiwyg/parser.ts'
import { serializeDocument } from '../editor/wysiwyg/serializer.ts'

const UNREACHABLE = 'Sky could not be reached. Try again.'

function collectTaskItems(node: Node, out: Node[]): void {
  if (node.type === 'list_item' && node.checked !== null && node.checked !== undefined) {
    out.push(node)
  }
  for (const child of node.children) collectTaskItems(child, out)
}

/**
 * Set the `index`-th GFM task checkbox (0-based in document order) to `checked`, preserving
 * frontmatter, code fences, HTML comments, line endings, and every untouched block verbatim.
 * Returns null when `index` is out of range.
 */
export function toggleMarkdownCheckbox(source: string, index: number, checked: boolean): string | null {
  if (index < 0 || !Number.isInteger(index)) return null
  const doc = parseDocument(source)
  const items: Node[] = []
  collectTaskItems(doc.root, items)
  const target = items[index]
  if (!target) return null
  if (target.checked === checked) return source
  target.checked = checked
  return serializeDocument(doc)
}

/**
 * Persist a checkbox toggle straight to `/docs/_api/content/<file>`, retrying once on a 409
 * version conflict so concurrent saves never clobber each other.
 */
export async function saveMarkdownCheckbox(
  file: string,
  index: number,
  checked: boolean,
): Promise<{ version: number | null }> {
  const url = `/docs/_api/content/${file.split('/').map(encodeURIComponent).join('/')}`
  for (let attempt = 0; ; attempt++) {
    const read = await fetch(url).catch(() => null)
    if (!read) throw new Error(UNREACHABLE)
    const doc = (await read.json().catch(() => ({}))) as { content?: unknown; version?: unknown; message?: string }
    if (!read.ok || typeof doc.content !== 'string') throw new Error(doc.message ?? 'The file could not be read.')

    const next = toggleMarkdownCheckbox(doc.content, index, checked)
    if (next === null) throw new Error('That checklist item could not be found in the file. Reload and try again.')
    if (next === doc.content) {
      return { version: typeof doc.version === 'number' ? doc.version : null }
    }

    const written = await fetch(url, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ content: next, version: doc.version }),
    }).catch(() => null)
    if (!written) throw new Error(UNREACHABLE)
    const answer = (await written.json().catch(() => ({}))) as { version?: unknown; message?: string }
    if (written.ok) {
      return { version: typeof answer.version === 'number' ? answer.version : null }
    }
    if (written.status === 409 && attempt === 0) continue
    throw new Error(
      written.status === 409
        ? 'The file changed while saving that checkbox. Try again.'
        : (answer.message ?? 'Could not save checkbox change.'),
    )
  }
}
