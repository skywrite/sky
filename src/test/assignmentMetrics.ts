import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ModelRuntime } from '@earendil-works/pi-coding-agent'
import { measureUsage, runWithUsageSource } from '#shared/ai/usageLog.ts'
import { totalInput } from '#universal/ai/tokenUsage.ts'

/** Use Pi's pinned catalog for comparable estimates. Missing rates are unknown, never free. */
export async function measured<T>(source: string, operation: () => Promise<T>) {
  const start = performance.now()
  const { value, records } = await measureUsage(() => runWithUsageSource(source, operation))
  const ms = Math.round(performance.now() - start)
  const dir = await mkdtemp(join(tmpdir(), 'sky-catalog-'))
  try {
    const runtime = await ModelRuntime.create({
      authPath: join(dir, 'auth.json'),
      modelsPath: null,
      refreshOnCreate: false,
    })
    let estimatedUSD: number | null = 0
    let tokens = 0
    for (const r of records) {
      const input = totalInput(r)
      tokens += input + r.output
      const cost = runtime.getModel(r.provider === 'gemini' ? 'google' : r.provider, r.model)?.cost
      if (!cost || estimatedUSD === null) {
        estimatedUSD = null
        continue
      }
      const rates =
        cost.tiers
          ?.filter((t) => input > t.inputTokensAbove)
          .sort((a, b) => b.inputTokensAbove - a.inputTokensAbove)[0] ?? cost
      estimatedUSD +=
        (r.input * rates.input +
          r.output * rates.output +
          r.cacheWrite * rates.cacheWrite +
          r.cacheRead * rates.cacheRead) /
        1_000_000
    }
    return {
      value,
      sky: { models: [...new Set(records.map((r) => r.model))], requests: records.length, tokens, estimatedUSD },
      ms,
    }
  } finally {
    await rm(dir, { force: true, recursive: true })
  }
}
