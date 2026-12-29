import { hasCustomEffort, requiresOpenAIReasoning, type EffortProfile } from './effort.ts'

/** Codex uses the model and effort. Never silently ignore a custom endpoint or a paid API tier. */
export function codexPreset(profile: EffortProfile & { baseUrl?: string }) {
  return (
    requiresOpenAIReasoning(profile) &&
    !profile.baseUrl &&
    !hasCustomEffort(profile) &&
    !(profile.options && 'serviceTier' in profile.options && profile.options.serviceTier)
  )
}
