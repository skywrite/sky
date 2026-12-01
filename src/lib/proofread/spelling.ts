/**
 * Spelling for every rich text input.
 *
 * Harper finds the misspelled words and offers its three closest fixes. It runs inside the service, on a thread of
 * its own, so the 20 MB engine never travels to a browser or a phone and nothing a person writes leaves the Mac.
 * The names the notebook already spells (its people, organizations and projects) count as known words, and so do the
 * words the person adds from an editor.
 *
 * Why Harper for spelling and a model for grammar, with the measurements: docs/README.md beside this file.
 */

import { Worker } from 'node:worker_threads'
import { exists, outputFile, readTextFile } from '#shared/fs/mod.ts'
import { EVERYDAY_WORDS } from './everydayWords.ts'

/** A misspelled stretch of one text, as offsets into it, with the closest fixes first. */
export interface SpellingFinding {
  start: number
  end: number
  suggestions: string[]
}

/** What finds misspellings. Production is Harper on its own thread; a test scripts one. */
export interface SpellingEngine {
  check(texts: string[]): Promise<SpellingFinding[][]>
  addWords(words: string[]): Promise<void>
  close(): void
}

export interface SpellingOptions {
  /** The names the notebook spells: people, organizations, projects. Read again every few minutes. */
  names: () => string[]
  /** Where the words the person adds are kept, outside the notebook. */
  wordsFile: string
  /** Test seam: production starts Harper. */
  engine?: (lost: () => void) => Promise<SpellingEngine>
  /** Test seam: production reads the clock. */
  now?: () => number
}

export interface Spelling {
  /** One list of findings per text, in order. When the engine cannot run, every list is empty. */
  check(texts: string[]): Promise<SpellingFinding[][]>
  /** A word the person says is right. It stops being marked everywhere, and stays so after a restart. */
  addWord(word: string): Promise<void>
}

/** New people and projects arrive during the day; their names become known words within this long. */
const NAMES_REFRESH_MS = 5 * 60_000
/** An engine that failed to start is tried again after this long, not on every keystroke. */
const RETRY_MS = 60_000
/** A word a person adds is one word: letters, with an apostrophe or hyphen inside. */
const WORD = /^[\p{L}\p{M}]+(?:['’-][\p{L}\p{M}]+)*$/u
const MAX_WORD_CHARS = 60

/** The words inside names: "Jane Doe" teaches "Jane" and "Doe". A capitalized word never excuses its lowercase twin. */
export function nameWords(names: string[]): string[] {
  const words = new Set<string>()
  for (const name of names) {
    for (const part of name.split(/[^\p{L}\p{M}'’]+/u)) {
      const word = part.replace(/^['’]+|['’]+$/g, '')
      if (word.length >= 2) words.add(word)
    }
  }
  return [...words]
}

/**
 * Whether a marked stretch is prose worth marking. Harper reads plain text, so it also marks the pieces of things
 * that are not words: `v2`, `README.md`'s `md`, a path's folders, a handle after `@`. Words in capitals are left
 * alone too, as every word processor leaves them: they are mostly acronyms a dictionary has never met.
 */
export function worthMarking(text: string, finding: { start: number; end: number }): boolean {
  const word = text.slice(finding.start, finding.end)
  if (word.length < 2) return false
  if (/\d/.test(word)) return false
  if (word === word.toUpperCase() && word !== word.toLowerCase()) return false
  const before = text[finding.start - 1] ?? ''
  const after = text[finding.end] ?? ''
  if (before !== '' && '/\\_@#'.includes(before)) return false
  if (after !== '' && '/\\_@'.includes(after)) return false
  // A file's extension or a site's ending: a dot with no space on either side.
  const glued = (char: string) => char !== '' && !/\s/.test(char)
  if (before === '.' && glued(text[finding.start - 2] ?? '')) return false
  if (after === '.' && glued(text[finding.end + 1] ?? '')) return false
  return true
}

function harper(lost: () => void): Promise<SpellingEngine> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL('./spellingWorker.ts', import.meta.url), { execArgv: [] })
    // The service decides when it stops; a waiting spelling thread never keeps it alive.
    worker.unref()
    const waiting = new Map<number, { resolve: (value: never) => void; reject: (error: Error) => void }>()
    let nextId = 0
    const ask = <T>(payload: { texts: string[] } | { words: string[] }): Promise<T> =>
      new Promise<T>((done, failed) => {
        const id = ++nextId
        waiting.set(id, { resolve: done as (value: never) => void, reject: failed })
        worker.postMessage({ id, ...payload })
      })
    const stop = (error: Error) => {
      reject(error)
      for (const entry of waiting.values()) entry.reject(error)
      waiting.clear()
      lost()
    }
    worker.on('message', (message: { ready?: true; id?: number; result?: unknown; error?: string }) => {
      if (message.ready) {
        resolve({
          check: (texts) => ask<SpellingFinding[][]>({ texts }),
          addWords: (words) => ask<void>({ words }),
          close: () => void worker.terminate(),
        })
        return
      }
      const entry = message.id === undefined ? undefined : waiting.get(message.id)
      if (!entry || message.id === undefined) return
      waiting.delete(message.id)
      if (message.error !== undefined) entry.reject(new Error(message.error))
      else entry.resolve(message.result as never)
    })
    worker.once('error', (error) => stop(error instanceof Error ? error : new Error(String(error))))
    worker.once('exit', (code) => stop(new Error(`The spelling engine stopped (code ${code}).`)))
  })
}

async function savedWords(file: string): Promise<string[]> {
  if (!(await exists(file))) return []
  try {
    const parsed = JSON.parse(await readTextFile(file)) as { words?: unknown }
    return Array.isArray(parsed.words) ? parsed.words.filter((word): word is string => typeof word === 'string') : []
  } catch {
    // A file a person broke by hand costs their added words until it is mended, never the spelling check.
    return []
  }
}

export function createSpelling(options: SpellingOptions): Spelling {
  const now = options.now ?? (() => performance.now())
  const start = options.engine ?? harper
  let engine: Promise<SpellingEngine> | null = null
  let failedAt: number | null = null
  let known = new Set<string>()
  let namesReadAt = 0

  const lost = () => {
    engine = null
    known = new Set()
  }

  /** Teaches the engine the words it has not been given yet. */
  async function teach(running: SpellingEngine, words: string[]): Promise<void> {
    const fresh = words.filter((word) => !known.has(word))
    if (fresh.length === 0) return
    for (const word of fresh) known.add(word)
    await running.addWords(fresh)
  }

  function ready(): Promise<SpellingEngine> {
    if (engine) return engine
    if (failedAt !== null && now() - failedAt < RETRY_MS)
      return Promise.reject(new Error('The spelling engine is resting.'))
    const starting = start(lost).then(async (running) => {
      namesReadAt = now()
      await teach(running, [...EVERYDAY_WORDS, ...nameWords(options.names()), ...(await savedWords(options.wordsFile))])
      failedAt = null
      return running
    })
    engine = starting
    starting.catch(() => {
      if (engine === starting) engine = null
      failedAt = now()
    })
    return starting
  }

  return {
    async check(texts) {
      try {
        const running = await ready()
        if (now() - namesReadAt > NAMES_REFRESH_MS) {
          namesReadAt = now()
          await teach(running, nameWords(options.names()))
        }
        const found = await running.check(texts)
        return texts.map((text, index) => (found[index] ?? []).filter((finding) => worthMarking(text, finding)))
      } catch {
        // No engine, no marks: the person keeps writing, and the next check tries again.
        return texts.map(() => [])
      }
    },

    async addWord(raw) {
      const word = raw.trim()
      if (word.length === 0 || word.length > MAX_WORD_CHARS || !WORD.test(word)) {
        throw new Error(`“${raw}” is not a single word, so it was not added to the dictionary.`)
      }
      const words = await savedWords(options.wordsFile)
      if (!words.includes(word)) {
        await outputFile(options.wordsFile, `${JSON.stringify({ words: [...words, word] }, null, 2)}\n`)
      }
      // The word is saved either way; an engine that is down learns it when it next starts.
      await ready().then(
        (running) => teach(running, [word]),
        () => {},
      )
    },
  }
}
