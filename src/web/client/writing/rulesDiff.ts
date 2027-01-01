import { diffChars, diffWordsWithSpace } from 'diff'
import { escapeHtml } from '../editor/wysiwyg/html.ts'

export type MarkdownBlockKind = 'h1' | 'h2' | 'p' | 'li'

export interface MarkdownDiffBlock {
  kind: MarkdownBlockKind
  status: 'eq' | 'mod' | 'del' | 'ins'
  html: string
}

interface ParsedBlock {
  kind: MarkdownBlockKind
  text: string
}

const stripInlineMarkdown = (text: string) => text.replace(/\*\*(.+?)\*\*/g, '$1').replace(/\*(.+?)\*/g, '$1')

export function inlineMarkdownHtml(text: string): string {
  return escapeHtml(text)
    .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
    .replace(/\*(.+?)\*/g, '<em>$1</em>')
}

export function countGuideStructure(markdown: string): { rules: number; headings: number } {
  let rules = 0
  let headings = 0
  for (const raw of markdown.replaceAll('\r\n', '\n').split('\n')) {
    const line = raw.trim()
    if (/^[-*]\s+/.test(line)) rules++
    else if (line.startsWith('## ')) headings++
  }
  return { rules, headings }
}

/**
 * Word-level diff with automatic character-level refinement on short paired edits
 * (so both prose edits and single-character punctuation changes like `—` vs `-` read cleanly).
 */
export function wordCharDiffHtml(fromText: string, toText: string): string {
  const from = stripInlineMarkdown(fromText)
  const to = stripInlineMarkdown(toText)
  if (from === to) return inlineMarkdownHtml(toText)

  const rawChanges: Array<{ value: string; added?: boolean; removed?: boolean }> = diffWordsWithSpace(from, to, {
    maxEditLength: 1000,
    timeout: 60,
  }) ?? [
    { value: from, removed: true },
    { value: to, added: true },
  ]

  // Merge adjacent runs of the same kind, then coalesce isolated horizontal spaces between consecutive edits
  // so multi-word replacements read as one clean <del>...</del><ins>...</ins> phrase instead of fragmented words.
  const runs: Array<{ type: 'eq' | 'del' | 'ins'; value: string }> = []
  let removedText = ''
  let addedText = ''
  const flushEdits = () => {
    if (removedText) runs.push({ type: 'del', value: removedText })
    if (addedText) runs.push({ type: 'ins', value: addedText })
    removedText = ''
    addedText = ''
  }
  for (let i = 0; i < rawChanges.length; i++) {
    const change = rawChanges[i]!
    if (change.removed) removedText += change.value
    else if (change.added) addedText += change.value
    else {
      const next = rawChanges[i + 1]
      if ((removedText || addedText) && /^[ \t]+$/.test(change.value) && (next?.added || next?.removed)) {
        removedText += change.value
        addedText += change.value
      } else {
        flushEdits()
        const prev = runs.at(-1)
        if (prev && prev.type === 'eq') prev.value += change.value
        else runs.push({ type: 'eq', value: change.value })
      }
    }
  }
  flushEdits()

  let html = ''
  for (let i = 0; i < runs.length; i++) {
    const cur = runs[i]!
    const next = runs[i + 1]
    if (cur.type === 'del' && next?.type === 'ins' && cur.value.length <= 24 && next.value.length <= 24) {
      const charParts = diffChars(cur.value, next.value)
      const shared = charParts
        .filter((part) => !part.added && !part.removed)
        .reduce((sum, p) => sum + p.value.length, 0)
      const ratio = shared / Math.max(cur.value.length, next.value.length, 1)
      if (ratio >= 0.55) {
        for (const part of charParts) {
          if (part.removed) html += `<del>${escapeHtml(part.value)}</del>`
          else if (part.added) html += `<ins>${escapeHtml(part.value)}</ins>`
          else html += escapeHtml(part.value)
        }
        i++
        continue
      }
    }
    if (cur.type === 'eq') html += escapeHtml(cur.value)
    else if (cur.type === 'del') html += `<del>${escapeHtml(cur.value)}</del>`
    else html += `<ins>${escapeHtml(cur.value)}</ins>`
  }
  return html
}

function parseMarkdownBlocks(markdown: string): ParsedBlock[] {
  const blocks: ParsedBlock[] = []
  for (const raw of markdown.replaceAll('\r\n', '\n').split('\n')) {
    const line = raw.trim()
    if (!line) continue
    if (line.startsWith('# ')) blocks.push({ kind: 'h1', text: line.slice(2).trim() })
    else if (line.startsWith('## ')) blocks.push({ kind: 'h2', text: line.slice(3).trim() })
    else if (/^[-*]\s+/.test(line)) blocks.push({ kind: 'li', text: line.replace(/^[-*]\s+/, '').trim() })
    else blocks.push({ kind: 'p', text: line })
  }
  return blocks
}

function wordSimilarity(a: string, b: string): number {
  const wordsOf = (text: string) =>
    new Set(
      stripInlineMarkdown(text)
        .toLowerCase()
        .match(/[a-z0-9'’]{3,}/g) ?? [],
    )
  const setA = wordsOf(a)
  const setB = wordsOf(b)
  if (!setA.size || !setB.size) return 0
  let common = 0
  for (const word of setA) if (setB.has(word)) common++
  return (2 * common) / (setA.size + setB.size)
}

/**
 * Block-aware rendered Markdown diff: matches unchanged or edited headings/paragraphs/bullets in order
 * and highlights inline word + character edits without exposing raw Markdown syntax noise.
 */
export function diffMarkdownBlocks(fromMd: string, toMd: string): MarkdownDiffBlock[] {
  const a = parseMarkdownBlocks(fromMd)
  const b = parseMarkdownBlocks(toMd)
  const n = a.length
  const m = b.length

  const simOf = (left: ParsedBlock, right: ParsedBlock): number => {
    if (left.text === right.text) return 2
    if (left.kind === right.kind) return wordSimilarity(left.text, right.text)
    return 0
  }

  const dp = Array.from({ length: n + 1 }, () => new Float64Array(m + 1))
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      let best = Math.max(dp[i + 1]![j]!, dp[i]![j + 1]!)
      const sim = simOf(a[i]!, b[j]!)
      if (sim >= 0.36) best = Math.max(best, sim + dp[i + 1]![j + 1]!)
      dp[i]![j] = best
    }
  }

  const blocks: MarkdownDiffBlock[] = []
  let i = 0
  let j = 0
  while (i < n && j < m) {
    const left = a[i]!
    const right = b[j]!
    const sim = simOf(left, right)
    if (sim >= 0.36 && Math.abs(dp[i]![j]! - (sim + dp[i + 1]![j + 1]!)) < 1e-6) {
      if (left.text === right.text) {
        blocks.push({ kind: right.kind, status: 'eq', html: inlineMarkdownHtml(right.text) })
      } else {
        blocks.push({ kind: right.kind, status: 'mod', html: wordCharDiffHtml(left.text, right.text) })
      }
      i++
      j++
    } else if (dp[i + 1]![j]! >= dp[i]![j + 1]!) {
      blocks.push({ kind: left.kind, status: 'del', html: `<del>${escapeHtml(stripInlineMarkdown(left.text))}</del>` })
      i++
    } else {
      blocks.push({
        kind: right.kind,
        status: 'ins',
        html: `<ins>${escapeHtml(stripInlineMarkdown(right.text))}</ins>`,
      })
      j++
    }
  }
  while (i < n) {
    const left = a[i++]!
    blocks.push({ kind: left.kind, status: 'del', html: `<del>${escapeHtml(stripInlineMarkdown(left.text))}</del>` })
  }
  while (j < m) {
    const right = b[j++]!
    blocks.push({
      kind: right.kind,
      status: 'ins',
      html: `<ins>${escapeHtml(stripInlineMarkdown(right.text))}</ins>`,
    })
  }
  return blocks
}

/** Accurate word-count addition/removal delta between two Markdown snapshots. */
export function wordDelta(fromMd: string, toMd: string): { added: number; removed: number } {
  const changes = diffWordsWithSpace(stripInlineMarkdown(fromMd), stripInlineMarkdown(toMd), {
    maxEditLength: 4000,
    timeout: 60,
  })
  const countWords = (text: string) => (text.match(/[A-Za-z0-9'’]+/g) ?? []).length
  if (!changes) return { added: countWords(toMd), removed: countWords(fromMd) }
  let added = 0
  let removed = 0
  for (const part of changes) {
    const count = countWords(part.value)
    if (part.added) added += count
    else if (part.removed) removed += count
  }
  return { added, removed }
}
