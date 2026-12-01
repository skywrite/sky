/**
 * The spelling engine's own thread.
 *
 * Harper builds its dictionary once, which takes about a third of a second and a few hundred megabytes, so it is
 * built here and kept. A paragraph then checks in about a millisecond, and a long document never holds up the
 * thread the service answers on.
 */

import { parentPort } from 'node:worker_threads'
import { Dialect, LocalLinter } from 'harper.js'
// The smaller engine file: with only the spell check on it answers the same as the full one, in less memory.
import { slimBinary } from 'harper.js/slimBinary'
import type { SpellingFinding } from './spelling.ts'

type Request = { id: number; texts: string[] } | { id: number; words: string[] }

const MAX_SUGGESTIONS = 3
/** Harper's suggestion kinds: 0 replaces the word, which is the only kind a misspelling gets. */
const REPLACE = 0

const port = parentPort
if (!port) throw new Error('The spelling engine runs on its own thread.')

const linter = new LocalLinter({ binary: slimBinary, dialect: Dialect.American })
await linter.setup()
// Spelling only. Harper's other rules are grammar and style advice; grammar is the model's job, and style is no one's.
const rules = await linter.getLintConfig()
for (const rule of Object.keys(rules)) rules[rule] = rule === 'SpellCheck'
await linter.setLintConfig(rules)

async function check(text: string): Promise<SpellingFinding[]> {
  const findings: SpellingFinding[] = []
  for (const lint of await linter.lint(text, { language: 'plaintext' })) {
    const span = lint.span()
    const suggestions: string[] = []
    for (const suggestion of lint.suggestions()) {
      if (suggestion.kind() === REPLACE && suggestions.length < MAX_SUGGESTIONS) {
        suggestions.push(suggestion.get_replacement_text())
      }
      suggestion.free()
    }
    findings.push({ start: span.start, end: span.end, suggestions })
    // The engine's objects live in its own memory until they are released; this thread stays up for days.
    span.free()
    lint.free()
  }
  return findings
}

port.on('message', async (request: Request) => {
  try {
    if ('words' in request) {
      await linter.importWords(request.words)
      port.postMessage({ id: request.id, result: null })
      return
    }
    const result: SpellingFinding[][] = []
    for (const text of request.texts) result.push(await check(text))
    port.postMessage({ id: request.id, result })
  } catch (error) {
    port.postMessage({ id: request.id, error: error instanceof Error ? error.message : String(error) })
  }
})

port.postMessage({ ready: true })
