import { z } from 'zod'
import type { ResolvedModel } from '#shared/ai/models.ts'
import type { AIUsageRecord } from '#shared/ai/usageLog.ts'
import type { PlainDateTime } from '#universal/dates/nbdt/mod.ts'
import { runAutomationAiTask } from './aiTask.ts'
import type { AutomationDeliveryLedger } from './deliveryLedger.ts'
import type { AutomationCommand } from './setupTypes.ts'
import {
  AI_TASK_COMMAND,
  createSampleSourceReader,
  type AutomationSourceReader,
  type SampleSourceEntry,
} from './sources.ts'
import { validateAutomationCharter, type CommandParamSpec } from './validate.ts'

export const SampleSourceEntrySchema = z
  .object({
    ref: z.string().trim().min(1).max(300),
    title: z.string().trim().max(240).optional(),
    content: z.string().max(40_000),
    accessError: z.string().trim().max(400).optional(),
  })
  .strict()

export const AutomationTrialRequestSchema = z
  .object({
    name: z.string().trim().min(1).max(120),
    contents: z.string().min(1).max(50_000),
    revising: z.boolean().optional(),
    setupOnlySources: z.array(z.string().trim().min(1).max(200)).max(50).optional(),
    sampleSources: z.array(SampleSourceEntrySchema).max(30).optional(),
  })
  .strict()

export type AutomationTrialRequest = z.infer<typeof AutomationTrialRequestSchema>

export const AutomationTrialSampleSchema = z
  .object({
    key: z.string(),
    title: z.string(),
    summary: z.string(),
    draft: z.string(),
    sources: z.array(z.string()),
    destination: z.string(),
  })
  .strict()

export const AutomationTrialUntestedSchema = z
  .object({
    run: z.string(),
    reason: z.string(),
  })
  .strict()

export const AutomationTrialResultSchema = z
  .object({
    outcome: z.enum(['acted', 'nothing', 'failed', 'untested']),
    summary: z.string(),
    checkedSources: z.array(z.string()),
    failedSources: z.array(z.object({ source: z.string(), reason: z.string() }).strict()),
    samples: z.array(AutomationTrialSampleSchema),
    suppressedEffects: z.array(z.string()),
    untested: z.array(AutomationTrialUntestedSchema),
    limits: z
      .object({
        durationMs: z.number(),
        costUsd: z.number(),
        maxDurationSec: z.number().optional(),
        maxCostUsd: z.number().optional(),
      })
      .strict(),
  })
  .strict()

export type AutomationTrialResult = z.infer<typeof AutomationTrialResultSchema>

export interface AutomationTrialContext {
  notebookRoot: string
  now: PlainDateTime
  commands: () => Promise<AutomationCommand[]>
  existingNames: () => Promise<Set<string>>
  getCommandParams?: (run: string) => Promise<Record<string, CommandParamSpec> | undefined>
  sourceReader: AutomationSourceReader
  deliveryLedger: AutomationDeliveryLedger
  model?: ResolvedModel
  estimateCostUsd?: (records: readonly AIUsageRecord[]) => number
}

const DEFAULT_SUPPRESSED_EFFECTS = ['external-writes', 'private-draft-write', 'delivery-ledger', 'schedule-state']

/**
 * Run a safe trial of a proposed or saved automation.
 * - Isolates all output and suppresses external writes, private disk writes,
 *   delivery ledger records, and schedule state stamps.
 * - Leaves the first real scheduled run's candidates completely eligible.
 * - Explicitly reports any command that cannot be safely simulated so the owner
 *   knows exactly what remains untested before authorization.
 */
export async function runAutomationTrial(
  rawInput: AutomationTrialRequest,
  context: AutomationTrialContext,
  signal?: AbortSignal,
): Promise<AutomationTrialResult> {
  const input = AutomationTrialRequestSchema.parse(rawInput)
  const startedAt = performance.now()
  const [commands, existingNames] = await Promise.all([context.commands(), context.existingNames()])

  const checked = await validateAutomationCharter(input.name, input.contents, {
    commands,
    existingNames,
    revising: Boolean(input.revising),
    getCommandParams: context.getCommandParams,
    setupOnlySources: input.setupOnlySources,
  })

  if (!checked.ok) {
    return AutomationTrialResultSchema.parse({
      outcome: 'failed',
      summary: checked.message,
      checkedSources: [],
      failedSources: [],
      samples: [],
      suppressedEffects: DEFAULT_SUPPRESSED_EFFECTS,
      untested: [],
      limits: { durationMs: Math.round(performance.now() - startedAt), costUsd: 0 },
    })
  }

  const automation = checked.automation
  const reader: AutomationSourceReader = input.sampleSources
    ? createSampleSourceReader(input.sampleSources as SampleSourceEntry[])
    : context.sourceReader

  const checkedSources = new Set<string>()
  const failedSources: { source: string; reason: string }[] = []
  const samples: z.infer<typeof AutomationTrialSampleSchema>[] = []
  const untested: z.infer<typeof AutomationTrialUntestedSchema>[] = []
  const notes: string[] = []
  let totalCostUsd = 0
  let maxDurationSec: number | undefined
  let maxCostUsd: number | undefined
  let anyFailed = false
  let anySimulated = false
  let anyActed = false

  for (let index = 0; index < automation.commands.length; index++) {
    const step = automation.commands[index]!
    if (step.run === AI_TASK_COMMAND) {
      anySimulated = true
      const result = await runAutomationAiTask({
        automationName: input.name,
        brief: automation.brief,
        args: step.args,
        mode: 'trial',
        notebookRoot: context.notebookRoot,
        now: context.now,
        sourceReader: reader,
        deliveryLedger: context.deliveryLedger,
        setupOnlySources: input.setupOnlySources,
        model: context.model,
        estimateCostUsd: context.estimateCostUsd,
        signal,
      })

      totalCostUsd += result.limits.costUsd
      maxDurationSec = result.limits.maxDurationSec
      maxCostUsd = result.limits.maxCostUsd
      for (const src of result.checkedSources) checkedSources.add(src)
      failedSources.push(...result.failedSources)
      samples.push(...result.samples)
      notes.push(result.message)

      if (result.outcome === 'acted') anyActed = true
      if (result.outcome === 'failed') {
        anyFailed = true
        if (automation.onFailure === 'stop') {
          for (const remaining of automation.commands.slice(index + 1)) {
            untested.push({
              run: remaining.run,
              reason: `Skipped because earlier dependent step ${step.run} failed during trial.`,
            })
          }
          break
        }
      }
      continue
    }

    untested.push({
      run: step.run,
      reason: `${step.run} does not support isolated trial simulation yet, so Sky validated its configuration without running it. Its live output and side effects remain untested until it runs.`,
    })
  }

  const outcome: AutomationTrialResult['outcome'] = anyFailed
    ? 'failed'
    : anyActed
      ? 'acted'
      : anySimulated
        ? 'nothing'
        : 'untested'

  const summary =
    notes.length > 0
      ? untested.length > 0
        ? `${notes.join(' ')} (${untested.length} other step${untested.length === 1 ? '' : 's'} remained untested.)`
        : notes.join(' ')
      : `Validated configuration safely, but ${untested.map((u) => u.run).join(', ')} could not be simulated without live side effects.`

  return AutomationTrialResultSchema.parse({
    outcome,
    summary,
    checkedSources: [...checkedSources],
    failedSources,
    samples,
    suppressedEffects: DEFAULT_SUPPRESSED_EFFECTS,
    untested,
    limits: {
      durationMs: Math.round(performance.now() - startedAt),
      costUsd: Math.round(totalCostUsd * 1_000_000) / 1_000_000,
      ...(maxDurationSec !== undefined ? { maxDurationSec } : {}),
      ...(maxCostUsd !== undefined ? { maxCostUsd } : {}),
    },
  })
}
