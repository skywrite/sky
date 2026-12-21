import { z } from 'zod'

export const outcomeSchema = z.enum(['completed', 'partial', 'blocked', 'failed'])
export type Outcome = z.infer<typeof outcomeSchema>
export const artifactSchema = z.object({
  path: z.string().min(1),
  digest: z.string().regex(/^[a-f0-9]{64}$/),
  bytes: z.number().int().positive(),
  kind: z.enum(['pdf', 'text', 'file']),
  document: z.object({ id: z.string().min(1), revision: z.string().min(1), origin: z.string().optional() }).optional(),
})
export type Artifact = z.infer<typeof artifactSchema>
export interface Evidence {
  check: 'download' | 'window' | 'control' | 'revision' | 'selection' | 'export' | 'draft' | 'preview' | 'procedure'
  source: string
  configuration?: string
  artifact?: Artifact
  operation?: string
  attempt?: number
}
export interface TaskResult {
  planId?: string
  success: boolean
  outcome: Outcome
  report: string
  files: string[]
  verified: Evidence[]
  unresolved?: { operation: string; attempt: number }[]
  next?: string
  error?: string
}

export function taskResult(
  outcome: Outcome,
  report: string,
  verified: Evidence[] = [],
  options: Pick<TaskResult, 'unresolved' | 'next'> = {},
): TaskResult {
  if (options.unresolved?.length) outcome = 'partial'
  if (outcome === 'completed' && !verified.length) {
    outcome = 'failed'
    report = 'No result was verified. Check the target before retrying.'
  }
  const success = outcome === 'completed'
  return {
    success,
    outcome,
    report,
    verified,
    files: verified.flatMap((v) => (v.artifact ? [v.artifact.path] : [])),
    ...options,
    ...(!success && { error: report }),
  }
}

export function taskOutcome(result: {
  outcome?: unknown
  signInFailure?: unknown
  stopped?: unknown
  cutShort?: unknown
  unresolved?: unknown[]
}): Outcome {
  if (result.unresolved?.length) return 'partial'
  if (result.signInFailure || result.outcome === 'blocked') return 'blocked'
  if (result.stopped || result.cutShort || result.outcome === 'partial') return 'partial'
  return result.outcome === 'completed' ? 'completed' : 'failed'
}

/** Check again after every wait, especially local confirmation. Drivers also enforce expiry at dispatch. */
export function checkActive(signal?: AbortSignal) {
  signal?.throwIfAborted()
}
