/**
 * What one update brought: the code an agent had against the code it downloaded, named by a model as structured
 * abilities and a brief improvements sentence. Every agent moves between its own two builds, so this reads the net
 * difference between them, never the commits.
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
const MAX_ABILITIES = 5
const READ = ['src', 'packages', 'docs']
const SKIPPED = ['**/*_test.*', 'src/test/**', '**/*Helpers.ts', '**/*.css', '**/bun.lock']

export interface UpdateAbility {
  title: string
  detail: string
}

export interface UpdateSummary {
  abilities: UpdateAbility[]
  /** One concise sentence summarizing fixes and improvements, when any. */
  improved?: string
}

const rawSummary = z.object({
  abilities: z.array(z.object({ title: z.string(), detail: z.string() })),
  improved: z.string(),
})

export type RawSummary = z.infer<typeof rawSummary>

/** Names what one part of a difference brought. Tests hand in their own. */
export type Namer = (difference: string, signal?: AbortSignal) => Promise<RawSummary>

const askModel: Namer = async (difference, signal) => {
  const { generateText, Output } = await import('ai')
  const { output: instructions } = renderPromptFile(await readPromptFile(PROMPT_FILE), 'whats-new.prompt.md', {})
  return runWithUsageSource('agents:updates', async () => {
    const result = await generateText({
      ...aiModelForTask('agent-updates'),
      instructions,
      prompt: difference,
      output: Output.object({ schema: rawSummary }),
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

const cleanPhrase = (text: string) => text.replace(/\s+/g, ' ').trim().replace(/\.$/, '')

function cleanSentence(text: string): string | undefined {
  const trimmed = text.replace(/\s+/g, ' ').trim()
  if (!trimmed) return undefined
  return /[.!?]$/.test(trimmed) ? trimmed : `${trimmed}.`
}

function tidySummary({ abilities, improved }: RawSummary): UpdateSummary {
  const seen = new Set<string>()
  const cleanAbilities: UpdateAbility[] = []
  for (const item of abilities) {
    const title = cleanPhrase(item.title)
    const detail = cleanPhrase(item.detail)
    if (!title || !detail) continue
    const key = title.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    cleanAbilities.push({ title, detail })
    if (cleanAbilities.length === MAX_ABILITIES) break
  }
  const cleanImproved = cleanSentence(improved)
  if (!cleanAbilities.length && !cleanImproved) return { abilities: [], improved: 'Small internal improvements.' }
  return cleanImproved ? { abilities: cleanAbilities, improved: cleanImproved } : { abilities: cleanAbilities }
}

/** What the update brought, as abilities plus a brief improvements note. Null only when both builds are the same. */
export async function whatsNew(
  code: string,
  from: string,
  to: string,
  signal?: AbortSignal,
  name: Namer = askModel,
): Promise<UpdateSummary | null> {
  const parts = await changedCode(code, from, to)
  if (parts.length === 0) return null
  const read: RawSummary[] = []
  for (const part of parts) read.push(await name(part, signal))
  const all: RawSummary = {
    abilities: read.flatMap((part) => part.abilities),
    improved: read
      .map((part) => part.improved.trim())
      .filter(Boolean)
      .join(' '),
  }
  const merged =
    parts.length > 1
      ? await name(
          [
            'The difference was too long to read at once. These items were found in its parts. Return the final summary.',
            '',
            'Abilities',
            ...all.abilities.map(({ title, detail }) => `${title} — ${detail}`),
            '',
            'Improved',
            all.improved,
          ].join('\n'),
          signal,
        )
      : all
  return tidySummary(merged)
}
