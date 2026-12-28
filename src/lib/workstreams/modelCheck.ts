import { generateText } from 'ai'
import { MISSING_ANTHROPIC_KEY } from '#shared/ai/llm/anthropicProvider.ts'
import { MISSING_CEREBRAS_KEY } from '#shared/ai/llm/cerebrasProvider.ts'
import { MISSING_GEMINI_KEY } from '#shared/ai/llm/geminiProvider.ts'
import { MISSING_OPENAI_KEY } from '#shared/ai/llm/openaiProvider.ts'
import { MISSING_OPENROUTER_KEY } from '#shared/ai/llm/openrouterProvider.ts'
import { MISSING_SUBQ_KEY } from '#shared/ai/llm/subqProvider.ts'
import { MISSING_XAI_KEY } from '#shared/ai/llm/xaiProvider.ts'
import { aiModel, getProfile, roleProfile, type ResolvedModel } from '#shared/ai/models.ts'
import { MISSING_TYPESAFE_KEY } from '#shared/ai/typesafe/client.ts'
import { readSkyConfigFile } from '#shared/config/loader.ts'
import { temporary } from '#shared/models/Chat/ChatEngine/streamRetry.ts'
import { effortLevels } from '#universal/ai/effort.ts'
import type { WorkstreamRun } from './types.ts'

// If the relay disappears between attempts the SDK looks for a guest key before it can send a request.
// Only recognize Sky's own missing-key errors. A provider rejection has its own retry policy.
const missingKeys = new Set([
  MISSING_ANTHROPIC_KEY,
  MISSING_CEREBRAS_KEY,
  MISSING_GEMINI_KEY,
  MISSING_OPENAI_KEY,
  MISSING_OPENROUTER_KEY,
  MISSING_SUBQ_KEY,
  MISSING_XAI_KEY,
  MISSING_TYPESAFE_KEY,
])

export const missingModelKey = (message: string) => missingKeys.has(message)

export function lostSharedConnection(previous: WorkstreamRun | undefined, message: string) {
  return (
    (previous?.status === 'completed' || previous?.status === 'interrupted') &&
    !previous.error &&
    previous.sharedModels === true &&
    missingModelKey(message)
  )
}

/** Old guests recorded a hard failure when the very first request fell back to a missing local key. */
export function strandedByRestart(last: WorkstreamRun, previous?: WorkstreamRun) {
  return (
    last.status === 'failed' &&
    last.sharedModels === false &&
    !last.modelFailure &&
    !last.terminalFailed &&
    !last.phase &&
    !last.artifactIds.length &&
    previous?.status === 'completed' &&
    last.ownerAction === previous.ownerAction &&
    last.grantRevision === previous.grantRevision &&
    lostSharedConnection(previous, last.error ?? '')
  )
}

/** Resolve the Reasoning role with minimal output and reasoning effort for a cheap liveness check. */
export function probeModel(): ResolvedModel {
  const aiConfig = readSkyConfigFile()?.parsed.ai
  const profile = getProfile(roleProfile('reasoning', aiConfig), aiConfig)
  const effort = effortLevels(profile).includes('low') ? ('low' as const) : undefined
  const resolved = aiModel('reasoning', { maxRetries: 0, maxOutputTokens: 16, ...(effort ? { effort } : {}) })
  if (profile.provider === 'cerebras' && profile.model === 'qwen-3.8-27b' && resolved.providerOptions?.openai) {
    return {
      ...resolved,
      maxOutputTokens: 16,
      providerOptions: {
        ...resolved.providerOptions,
        openai: { ...resolved.providerOptions.openai, reasoningEffort: 'none' },
      },
    }
  }
  return { ...resolved, maxOutputTokens: 16 }
}

/** Whether the model that does the assignments answers at the moment. */
export async function modelAnswers(): Promise<boolean> {
  const signal = AbortSignal.timeout(60_000)
  try {
    await generateText({ ...probeModel(), prompt: 'Reply with OK.', abortSignal: signal })
    return true
  } catch (error) {
    // A refusal is an answer too. The next attempt then shows the owner what is wrong.
    return !signal.aborted && !temporary(error)
  }
}
