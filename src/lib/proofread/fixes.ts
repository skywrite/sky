/**
 * From a corrected text back to the fixes that make it: the words that differ, each as a stretch of the original
 * and what goes in its place. A model returns a whole corrected paragraph; a person accepts one fix at a time.
 */

/** A stretch of the original text and what replaces it. */
export interface GrammarFix {
  start: number
  end: number
  replacement: string
}

interface Word {
  text: string
  start: number
  end: number
}

/** Letters and digits, with an apostrophe or hyphen inside: "it's" and "co-op" are one word each. */
const WORD = /[\p{L}\p{M}\p{N}]+(?:['’-][\p{L}\p{M}\p{N}]+)*/gu

/** Past this share of changed words the model rewrote the text instead of correcting it, and nothing is offered. */
const REWRITE_SHARE = 0.4
/** A short text may change by this many words whatever its length: "me and him was" is four of five. */
const ALWAYS_ALLOWED = 6

function wordsOf(text: string): Word[] {
  return Array.from(text.matchAll(WORD), (match) => ({
    text: match[0],
    start: match.index,
    end: match.index + match[0].length,
  }))
}

const same = (a: string, b: string) => a === b || a.replace(/’/g, "'") === b.replace(/’/g, "'")

/** The longest run of words both texts share, as index pairs, by the classic table. */
function shared(a: Word[], b: Word[]): Array<[number, number]> {
  const rows = a.length + 1
  const cols = b.length + 1
  const table = new Uint16Array(rows * cols)
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) {
      table[i * cols + j] = same(a[i]!.text, b[j]!.text)
        ? table[(i + 1) * cols + j + 1]! + 1
        : Math.max(table[(i + 1) * cols + j]!, table[i * cols + j + 1]!)
    }
  }
  const pairs: Array<[number, number]> = []
  let i = 0
  let j = 0
  while (i < a.length && j < b.length) {
    if (same(a[i]!.text, b[j]!.text)) {
      pairs.push([i, j])
      i++
      j++
    } else if (table[(i + 1) * cols + j]! >= table[i * cols + j + 1]!) i++
    else j++
  }
  return pairs
}

/**
 * The fixes that turn `original` into `corrected`, word by word. Punctuation and spacing changes are not fixes:
 * the model is told to leave them, and a comma it adds anyway is not worth a mark. Empty when the texts read the
 * same, or when so much changed that it is a rewrite.
 */
export function fixesBetween(original: string, corrected: string): GrammarFix[] {
  const a = wordsOf(original)
  const b = wordsOf(corrected)
  if (a.length === 0 || b.length === 0) return []
  const fixes: GrammarFix[] = []
  let changed = 0
  let ai = 0
  let bi = 0
  const hunk = (aEnd: number, bEnd: number) => {
    const gone = a.slice(ai, aEnd)
    const come = b.slice(bi, bEnd)
    if (gone.length === 0 && come.length === 0) return
    changed += Math.max(gone.length, come.length)
    if (gone.length === come.length) {
      // Word for word: each is its own fix, so a misspelling can be taken without the grammar beside it.
      for (const [index, word] of gone.entries()) {
        fixes.push({ start: word.start, end: word.end, replacement: come[index]!.text })
      }
    } else if (gone.length === 0) {
      // Words to add: they join the word before them, or the one after when they open the text.
      const text = corrected.slice(come[0]!.start, come.at(-1)!.end)
      const before = a[ai - 1]
      const after = a[ai]
      if (before) fixes.push({ start: before.start, end: before.end, replacement: `${before.text} ${text}` })
      else if (after) fixes.push({ start: after.start, end: after.end, replacement: `${text} ${after.text}` })
    } else if (come.length === 0) {
      // Words to drop, with the space that followed them.
      const end = gone.at(-1)!.end
      const space = original.slice(end).match(/^[ \t]+/)?.[0].length ?? 0
      fixes.push({ start: gone[0]!.start, end: end + space, replacement: '' })
    } else {
      fixes.push({
        start: gone[0]!.start,
        end: gone.at(-1)!.end,
        replacement: corrected.slice(come[0]!.start, come.at(-1)!.end),
      })
    }
  }
  for (const [i, j] of shared(a, b)) {
    hunk(i, j)
    ai = i + 1
    bi = j + 1
  }
  hunk(a.length, b.length)
  if (changed > Math.max(ALWAYS_ALLOWED, a.length * REWRITE_SHARE)) return []
  return fixes
}
