/** The page's calls to the service's proofreading routes (service/handler/proofread). */

/** The Settings page's two switches: Sky's spelling check, and the grammar check. */
export interface Switches {
  spelling: boolean
  grammar: boolean
}

/** What Settings allows. Null when the service did not say; then nothing is checked and the browser's own stays. */
export async function readSwitches(): Promise<Switches | null> {
  try {
    const response = await fetch('/proofread/_api/settings')
    if (!response.ok) return null
    const body = (await response.json()) as Partial<Switches>
    return typeof body.spelling === 'boolean' && typeof body.grammar === 'boolean'
      ? { spelling: body.spelling, grammar: body.grammar }
      : null
  } catch {
    return null
  }
}

/** A misspelled stretch of one checked text, as offsets into it, closest fixes first. */
export interface Finding {
  start: number
  end: number
  suggestions: string[]
}

/** Misspellings in each text, in order; null when the service did not answer, which leaves the marks as they were. */
export async function checkSpelling(texts: string[]): Promise<Finding[][] | null> {
  try {
    const response = await fetch('/proofread/_api/spelling', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ texts }),
    })
    if (!response.ok) return null
    const body = (await response.json()) as { findings?: unknown }
    return Array.isArray(body.findings) ? (body.findings as Finding[][]) : null
  } catch {
    return null
  }
}

/** A stretch of one checked text and what the grammar check would put in its place. */
export interface Fix {
  start: number
  end: number
  replacement: string
}

/**
 * The grammar fixes for one paragraph. Null when there is no answer to keep: the service did not answer, or it
 * skipped the check because its model was down or slow. The next pause in that paragraph asks again.
 */
export async function checkGrammar(text: string): Promise<Fix[] | null> {
  try {
    const response = await fetch('/proofread/_api/grammar', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text }),
    })
    if (!response.ok) return null
    const body = (await response.json()) as { fixes?: unknown; skipped?: boolean }
    return body.skipped || !Array.isArray(body.fixes) ? null : (body.fixes as Fix[])
  } catch {
    return null
  }
}

/** Adds a word to the person's dictionary. Null when it was added, else why it was not, in words to show. */
export async function addWord(word: string): Promise<string | null> {
  try {
    const response = await fetch('/proofread/_api/words', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ word }),
    })
    if (response.ok) return null
    const body = (await response.json().catch(() => null)) as { message?: string } | null
    return body?.message ?? `“${word}” was not added: the service answered ${response.status}.`
  } catch {
    return `“${word}” was not added: the service did not answer. Try again in a moment.`
  }
}
