import type { Questions, RequestOptions, SystemOneRequest, SystemOneResult, TypeSafeClient } from '@typesafe-ai/sdk'
import { type AIUsageRecord, currentUsageSource, logAIUsage } from '#shared/ai/usageLog.ts'
import { ZonedDateTime } from '#universal/dates/nbdt/mod.ts'

/**
 * Ask a System One decision model (`typesafe` Jev or `subq` Snap) the
 * questions, and record the request the way every model call is recorded:
 * one line in the usage log under its provider, with the model returned and
 * the input tokens — decision models bill input only — so `sky ai:usage`
 * shows it beside the language models. `sink` is the record's destination,
 * the usage log unless a test listens instead.
 */
export async function askSystemOne<const Q extends Questions>(
  client: TypeSafeClient,
  provider: string,
  request: SystemOneRequest<Q>,
  options: RequestOptions & { sink?: (record: AIUsageRecord) => void | Promise<void> } = {},
): Promise<SystemOneResult<Q>> {
  const { sink = logAIUsage, ...requestOptions } = options
  const result = await client.systemOne(request, requestOptions)
  void sink({
    ts: ZonedDateTime.now().toString(),
    source: currentUsageSource(),
    provider,
    model: result.model,
    input: result.usage.input_tokens ?? 0,
    cacheRead: 0,
    cacheWrite: 0,
    output: result.usage.output_tokens ?? 0,
  })
  return result
}

/** Ask TypeSafe's Jev the questions and record usage under provider `typesafe`. */
export function askTypeSafe<const Q extends Questions>(
  client: TypeSafeClient,
  request: SystemOneRequest<Q>,
  options: RequestOptions & { sink?: (record: AIUsageRecord) => void | Promise<void> } = {},
): Promise<SystemOneResult<Q>> {
  return askSystemOne(client, 'typesafe', request, options)
}
