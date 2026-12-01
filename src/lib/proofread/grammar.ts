/**
 * Grammar for every rich text input.
 *
 * A language model reads the paragraph a person just wrote and returns it corrected; the words that differ become
 * fixes to take one at a time (fixes.ts). The model is Qwen on Cerebras, the owner's choice for its speed: a
 * paragraph comes back in about a third of a second. When Cerebras is down, slow or has no key, the check is
 * skipped: nothing is marked, nothing is retried and no other model is asked.
 *
 * The measurements behind the model, its thinking level and the time limit: docs/README.md beside this file.
 */

import { generateText } from 'ai'
import { getProfile, type ModelProfile, type ProfileName, resolveProfile } from '#shared/ai/models.ts'
import { stripWrappingCodeFence } from '#shared/ai/stripCodeFence.ts'
import { runWithUsageSource } from '#shared/ai/usageLog.ts'
import { readPromptFile } from '#shared/prompts/load.ts'
import { renderPromptFile } from '#shared/prompts/mod.ts'
import { fixesBetween, type GrammarFix } from './fixes.ts'

export type { GrammarFix }

export interface Grammar {
  /**
   * The fixes for one paragraph, as stretches of it; empty when it reads right. Null when the check was skipped —
   * the model was down, slow or without a key, or the paragraph was too long — so the page knows not to keep the
   * answer and asks again at a later pause.
   */
  check(text: string, signal?: AbortSignal): Promise<GrammarFix[] | null>
}

export interface GrammarOptions {
  /** Test seam: production asks Qwen on Cerebras. */
  ask?: (prompt: string, signal?: AbortSignal) => Promise<string>
}

// The owner's ruling (2026-11-30): Qwen on Cerebras, and when it is down the check is skipped.
const GRAMMAR_PROFILE = 'default-cerebras-qwen-3.8' satisfies ProfileName
/**
 * The preset thinks at `high`. Measured on made-up sentences, `medium` was right as often, never took more than a
 * second, and spent half the tokens; `high` took over 1.8 seconds one time in ten, and with thinking off a third of
 * the answers left mistakes in. The preset itself is not changed: the chat keeps its own setting.
 */
const THINKING = 'medium'
/** Past this the person has moved on; an answer that late would mark text they are no longer looking at. */
const CHECK_TIMEOUT_MS = 2000
/** A paragraph longer than this is not what a pause in typing should send off. */
const MAX_CHARS = 2000
/** What the page puts where code or a link's words were, so the model reads around them (text.ts in the client). */
export const LEFT_OUT = '█'

const PROMPT_FILE = new URL('./prompts/grammar.prompt.md', import.meta.url).pathname

async function askModel(prompt: string, signal?: AbortSignal): Promise<string> {
  return runWithUsageSource('proofread:grammar', async () => {
    const preset = getProfile(GRAMMAR_PROFILE)
    const profile = { ...preset, options: { ...preset.options, reasoningEffort: THINKING } } as ModelProfile
    const { text } = await generateText({
      ...resolveProfile(profile, { maxRetries: 0 }),
      prompt,
      abortSignal: signal,
      timeout: CHECK_TIMEOUT_MS,
    })
    return text
  })
}

/**
 * The fixes worth a mark. A change of capitals alone is dropped: casual writing starts sentences small on purpose.
 * So is anything that touches what the page left out, which the model was told to keep.
 */
export function worthOffering(text: string, fixes: GrammarFix[]): GrammarFix[] {
  return fixes.filter((fix) => {
    const original = text.slice(fix.start, fix.end)
    if (original.toLowerCase() === fix.replacement.toLowerCase()) return false
    return !original.includes(LEFT_OUT) && !fix.replacement.includes(LEFT_OUT)
  })
}

export function createGrammar(options: GrammarOptions = {}): Grammar {
  const ask = options.ask ?? askModel
  return {
    async check(text, signal) {
      if (text.trim() === '') return []
      if (text.length > MAX_CHARS) return null
      try {
        const { output: prompt } = renderPromptFile(await readPromptFile(PROMPT_FILE), 'grammar.prompt.md', {
          user: { text },
        })
        const corrected = stripWrappingCodeFence(await ask(prompt, signal))
        return worthOffering(text, fixesBetween(text, corrected))
      } catch {
        // Down, slow, or no key: skipped. The person keeps writing and a later pause asks again.
        return null
      }
    },
  }
}
