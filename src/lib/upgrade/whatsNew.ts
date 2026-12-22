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
const READ = ['src', 'packages', 'docs']
const SKIPPED = ['**/*_test.*', 'src/test/**', '**/*Helpers.ts', '**/*.css', '**/bun.lock']

const headlines = z.object({ headlines: z.array(z.string()) })

/** Names what is new in one part of a difference. Tests hand in their own. */
export type Namer = (difference: string, signal?: AbortSignal) => Promise<string[]>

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
    return result.output.headlines
  })
}

/** The changed code in parts a model can read, without tests, styles and lockfiles. */
export async function changedCode(code: string, from: string, to: string, partLimit = PART_LIMIT): Promise<string[]> {
  const compare = ['diff', '--no-ext-diff', '--no-textconv', '--no-color', '--find-renames', '--unified=0', from, to]
  const difference = await gitText(code, ...compare, '--', ...READ, ...SKIPPED.map((glob) => `:(exclude,glob)${glob}`))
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

export async function whatsNew(
  code: string,
  from: string,
  to: string,
  signal?: AbortSignal,
  name: Namer = askModel,
): Promise<string[]> {
  const parts = await changedCode(code, from, to)
  if (parts.length === 0) return []
  const found: string[][] = []
  for (const part of parts) found.push(tidy(await name(part, signal)))
  const lines = found.flat()
  if (found.filter((part) => part.length).length < 2) return tidy(lines)
  return tidy(
    await name(
      `The difference was too long to read at once. These are the lines found in each part. Return the final list.\n\n${lines.join('\n')}`,
      signal,
    ),
  )
}
