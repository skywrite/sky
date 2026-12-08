/** The two hosts. `A` asks; `B` knows the material and answers. */
export type PodcastHost = 'A' | 'B'

export interface PodcastTurn {
  host: PodcastHost
  /** What the host says, with any sound marks (`<laugh>`, `<short pause>`) left in place for the voice */
  text: string
  /** How the line is said, for the few lines that need telling */
  style?: string
}

/** A stretch of the conversation on one subject: it is voiced on its own, and the player can jump to it. */
export interface PodcastPart {
  /** What the part covers, from its heading; empty for a script written without headings */
  title: string
  turns: PodcastTurn[]
  /** Spoken words, sound marks left out */
  words: number
}

export interface PodcastScript {
  parts: PodcastPart[]
  words: number
}

/** A script that cannot be voiced as written. Its message tells the writer what to change. */
export class PodcastScriptError extends Error {
  override name = 'PodcastScriptError'
}

/**
 * About how fast the two hosts talk. Measured on their own recordings, pauses included: 135 to 140
 * words a minute in a quick exchange of short lines, up to 180 when the turns run long. A script of
 * mixed turns lands near the middle.
 */
export const WORDS_A_MINUTE = 160

/**
 * One part is one request to the voice model. Google documents about eleven minutes of sound as the
 * most a request returns; at the slowest pace measured, this many words stays inside that.
 */
export const PART_WORDS_MAX = 1200

/** Thirty minutes: past this a script is more likely a mistake than an episode. */
export const EPISODE_WORDS_MAX = 30 * WORDS_A_MINUTE

/** A delivery note is a few words; a sentence of direction makes the voice drift. */
const STYLE_CHARS_MAX = 80

/** The name a lead-in gets when the script's first heading comes after it. */
const LEAD_IN = 'Opening'

const HEADING = /^#{1,6}\s+(.+?)\s*#*$/
const RULE = /^([-*_])(?:\s*\1){2,}$/
// `A: …`, `B (amused): …`, and the bold or bulleted forms a model reaches for: `**A:** …`, `- B: …`.
const TURN =
  /^(?:[-*•]\s+)?(?:\*\*|__)?\s*([AB])\s*(?:[([]\s*([^)\]]*?)\s*[)\]])?\s*(?:\*\*|__)?\s*:\s*(?:\*\*|__)?\s*(.*)$/i
// Marks for a sound or a pause, and the other host's murmur under a line: said by the voice, never read as words.
const MARKS = /<[^<>]*>|\|[^|]*\|/g

/** The words a line will be heard as: its sound marks are not words. */
export function spokenWords(text: string): number {
  return text.replace(MARKS, ' ').split(/\s+/).filter(Boolean).length
}

/** About how long this many words take to say, to the nearest minute, and never less than one. */
export function minutesOf(words: number): number {
  return Math.max(1, Math.round(words / WORDS_A_MINUTE))
}

const count = (words: number) => words.toLocaleString('en-US')
const quoted = (line: string) => (line.length > 60 ? `${line.slice(0, 59)}…` : line)

/**
 * Read a script as the chat writes it: one turn per line, each starting `A:` or `B:`, with a
 * `# heading` line where a new part begins. A delivery note can follow the letter in parentheses.
 * Anything else on a line of its own is refused, since the voices would read it aloud.
 */
export function parsePodcastScript(source: string): PodcastScript {
  const parts: PodcastPart[] = []
  let current: PodcastPart | null = null
  for (const [index, raw] of source.split(/\r?\n/).entries()) {
    const line = raw.trim()
    if (!line || RULE.test(line)) continue
    const heading = HEADING.exec(line)
    if (heading) {
      current = { title: heading[1]!.replace(/^(\*\*|__)(.*)\1$/, '$2').trim(), turns: [], words: 0 }
      parts.push(current)
      continue
    }
    const turn = TURN.exec(line)
    if (!turn) {
      throw new PodcastScriptError(
        `Line ${index + 1} does not start with "A:" or "B:": "${quoted(line)}". ` +
          'Put each turn on one line, starting with the host who says it; a line starting with # names a part.',
      )
    }
    const [, letter, style, said] = turn
    const text = said!.replace(/\s+/g, ' ').trim()
    if (!text) throw new PodcastScriptError(`Line ${index + 1} names a host and gives them nothing to say.`)
    if (style && style.length > STYLE_CHARS_MAX) {
      throw new PodcastScriptError(
        `The delivery note on line ${index + 1} is too long. Keep it to a few words, such as "amused", or leave it out.`,
      )
    }
    if (!current) {
      current = { title: '', turns: [], words: 0 }
      parts.push(current)
    }
    const words = spokenWords(text)
    current.turns.push({ host: letter!.toUpperCase() as PodcastHost, text, ...(style ? { style } : {}) })
    current.words += words
  }

  const spoken = parts.filter((part) => part.turns.length > 0)
  if (spoken.length === 0) {
    throw new PodcastScriptError(
      'The script has no turns. Write each turn on its own line, starting with "A:" or "B:".',
    )
  }
  // Turns before the first heading are a part too, and the player needs a name for it.
  if (spoken.length > 1 && !spoken[0]!.title) spoken[0]!.title = LEAD_IN

  for (const part of spoken) {
    if (part.words <= PART_WORDS_MAX) continue
    const which = part.title ? `"${part.title}"` : 'The script'
    throw new PodcastScriptError(
      `${which} is ${count(part.words)} words, about ${minutesOf(part.words)} minutes, with no break. ` +
        `A part can hold ${count(PART_WORDS_MAX)} words: add a # heading line where the subject changes.`,
    )
  }
  const words = spoken.reduce((sum, part) => sum + part.words, 0)
  if (words > EPISODE_WORDS_MAX) {
    throw new PodcastScriptError(
      `The script is ${count(words)} words, about ${minutesOf(words)} minutes. ` +
        `An episode can hold ${count(EPISODE_WORDS_MAX)} words, about ${minutesOf(EPISODE_WORDS_MAX)} minutes: ` +
        'cut it down, or make it two episodes.',
    )
  }
  return { parts: spoken, words }
}
