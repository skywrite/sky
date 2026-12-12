import { aiModelByProfile, ASTRA_PROFILE, type ResolvedModel } from '#shared/ai/models.ts'

/** Preflight and simple geometry need less reasoning than detailed planning and review. */
export function imagePlanningModel(complexity: 'simple' | 'complex' = 'complex'): ResolvedModel {
  return aiModelByProfile(ASTRA_PROFILE, { effort: complexity === 'simple' ? 'low' : 'high' })
}
