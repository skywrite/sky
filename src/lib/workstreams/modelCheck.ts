import { generateText } from 'ai'
import { aiModel, getProfile, roleProfile, type ResolvedModel } from '#shared/ai/models.ts'
import { readSkyConfigFile } from '#shared/config/loader.ts'
import { temporary } from '#shared/models/Chat/ChatEngine/streamRetry.ts'
import { effortLevels } from '#universal/ai/effort.ts'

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
