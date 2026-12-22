/**
 * What one update brought: the code an agent had against the code it downloaded, named by a model in a few headlines.
 * Every agent moves between its own two builds, so this reads the net difference between them, never the commits.
 */

import { z } from 'zod'
import { aiModelForTask } from '#shared/ai/models.ts'
import { runWithUsageSource } from '#shared/ai/usageLog.ts'
import { readPromptFile } from '#shared/prompts/load.ts'
import { renderPromptFile } from '#shared/prompts/mod.ts'
import { gitText } from './git.ts'

const PROMPT_FILE = new URL('./prompts/whats-new.prompt.md', import.meta.url).pathname

/** The start of a file says what it is for. Reading every changed file matters more than reading one to its end. */
const FILE_LIMIT = 5000
/** About 100,000 tokens, which every language preset can read at once. */
const PART_LIMIT = 400_000
const MAX_LINES = 5
/** An update with fewer new abilities also says what it fixed or changed. */
const FEW_LINES = 3
const READ = ['src', 'packages', 'docs']
const SKIPPED = ['**/*_test.*', 'src/test/**', '**/*Helpers.ts', '**/*.css', '**/bun.lock']

const headlines = z.object({ abilities: z.array(z.string()), changes: z.array(z.string()) })

/** Names what one part of a difference brought. Tests hand in their own. */
export type Namer = (difference: string, signal?: AbortSignal) => Promise<z.infer<typeof headlines>>

const askModel: Namer = async (difference, signal) => {
  const { generateText, Output } = await import('ai')
  const { output: instructions } = renderPromptFile(await readPromptFile(PROMPT_FILE), 'whats-new.prompt.md', {})
  return runWithUsageSource('agents:updates', async () => {
    const result = await generateText({
      ...aiModelForTask('agent-updates'),
      instructions,
      prompt: difference,
      output: Output.object({ schema: headlines }),
      abortSignal: AbortSignal.any([AbortSignal.timeout(300_000), ...(signal ? [signal] : [])]),
    })
    return result.output
  })
}

/**
 * The changed code in parts a model can read, without tests, styles and lockfiles. An update that changed nothing else
 * is read whole, so it can still say what it changed.
 */
export async function changedCode(code: string, from: string, to: string, partLimit = PART_LIMIT): Promise<string[]> {
  const compare = ['diff', '--no-ext-diff', '--no-textconv', '--no-color', '--find-renames', '--unified=0', from, to]
  const difference =
    (await gitText(code, ...compare, '--', ...READ, ...SKIPPED.map((glob) => `:(exclude,glob)${glob}`))) ||
    (await gitText(code, ...compare, '--'))
  const parts: string[] = []
  for (const file of difference.split(/^(?=diff --git )/m)) {
    if (!file) continue
    const start = file.length > FILE_LIMIT ? `${file.slice(0, FILE_LIMIT)}\n(cut short)\n` : file
    const last = parts.at(-1)
    if (last !== undefined && last.length + start.length <= partLimit) parts[parts.length - 1] = last + start
    else parts.push(start)
  }
  return parts
}

/** How many files the update changed, counted as GitHub's comparison page counts them. */
export async function changedFiles(code: string, from: string, to: string): Promise<number> {
  const summary = await gitText(code, 'diff', '--no-ext-diff', '--find-renames', '--shortstat', from, to, '--')
  return Number(/^\s*(\d+) files? changed/.exec(summary)?.[1] ?? 0)
}

const tidy = (lines: string[]) =>
  [...new Set(lines.map((line) => line.replace(/\s+/g, ' ').trim().replace(/\.$/, '')).filter(Boolean))].slice(
    0,
    MAX_LINES,
  )

/** New abilities first. A short list goes on with what else changed. */
function listed({ abilities, changes }: Awaited<ReturnType<Namer>>) {
  const first = tidy(abilities)
  return tidy([...first, ...changes]).slice(0, Math.max(first.length, FEW_LINES))
}

/** What the update brought, in a few lines. Empty only when both builds are the same. */
export async function whatsNew(
  code: string,
  from: string,
  to: string,
  signal?: AbortSignal,
  name: Namer = askModel,
): Promise<string[]> {
  const parts = await changedCode(code, from, to)
  if (parts.length === 0) return []
  const read: Awaited<ReturnType<Namer>>[] = []
  for (const part of parts) read.push(await name(part, signal))
  const all = { abilities: read.flatMap((part) => part.abilities), changes: read.flatMap((part) => part.changes) }
  const merged =
    parts.length > 1
      ? await name(
          `The difference was too long to read at once. These lines were found in its parts. Return the final lists.\n\nAbilities\n${all.abilities.join('\n')}\n\nChanges\n${all.changes.join('\n')}`,
          signal,
        )
      : all
  const lines = listed(merged)
  return lines.length ? lines : ['Small changes']
}
