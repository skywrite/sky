import { diffWordsWithSpace } from 'diff'
import { escapeHtml } from '../editor/wysiwyg/html.ts'

function diffSegment(from: string, to: string): string {
  // A wholesale rewrite should not tie up the page looking for tiny word matches.
  const changes: { value: string; added?: boolean; removed?: boolean }[] = diffWordsWithSpace(from, to, {
    maxEditLength: 800,
    timeout: 40,
  }) ?? [
    { value: from, removed: true },
    { value: to, added: true },
  ]
  let html = ''
  let removedText = ''
  let addedText = ''
  const flush = () => {
    if (removedText) html += `<del>${escapeHtml(removedText)}</del>`
    if (addedText) html += `<ins>${escapeHtml(addedText)}</ins>`
    removedText = ''
    addedText = ''
  }
  for (const [index, change] of changes.entries()) {
    if (change.removed) removedText += change.value
    else if (change.added) addedText += change.value
    else {
      const next = changes[index + 1]
      // Shared horizontal spaces inside a replaced phrase belong in both readings; keep newlines out of runs.
      if ((removedText || addedText) && /^[ \t]+$/.test(change.value) && (next?.added || next?.removed)) {
        removedText += change.value
        addedText += change.value
      } else {
        flush()
        html += escapeHtml(change.value)
      }
    }
  }
  flush()
  return html
}

/**
 * Compare an earlier draft version (`from`) to a newer version (`to`):
 * removals from `from` render in `<del>`, additions in `to` render in `<ins>`.
 * When both drafts share the same paragraph boundaries, diff paragraph by paragraph
 * so a closing line never bleeds onto the end of the previous paragraph.
 */
export function writingDraftDiffHtml(from: string, to: string): string {
  if (from === to) return escapeHtml(from)
  const fromParts = from.split(/(\n{2,})/)
  const toParts = to.split(/(\n{2,})/)
  const sameBoundaries =
    fromParts.length === toParts.length &&
    fromParts.length > 1 &&
    fromParts.every((part, i) => i % 2 === 0 || part === toParts[i])
  if (sameBoundaries) {
    return fromParts
      .map((part, i) => (i % 2 === 1 ? part : part === toParts[i]! ? escapeHtml(part) : diffSegment(part, toParts[i]!)))
      .join('')
  }
  return diffSegment(from, to)
}
