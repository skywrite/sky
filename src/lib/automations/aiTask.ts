import * as path from 'node:path'
import { tool, type ToolSet } from 'ai'
import { z } from 'zod'
import { getProfile, resolveProfile, taskProfile, type ResolvedModel } from '#shared/ai/models.ts'
import { tokenUsageOf } from '#shared/ai/usage.ts'
import { measureUsage, runWithUsageSource, type AIUsageRecord } from '#shared/ai/usageLog.ts'
import { outputFile, rename } from '#shared/fs/mod.ts'
import type { RunOutcome } from '#shared/models/Automation/state.ts'
import ChatEngine from '#shared/models/Chat/ChatEngine/mod.ts'
import { readPromptFile } from '#shared/prompts/load.ts'
import { renderPromptFile } from '#shared/prompts/mod.ts'
import { instantNow, type PlainDateTime } from '#universal/dates/nbdt/mod.ts'
import { normalizeDeliveryKey, type AutomationDeliveryLedger, type DeliveredItem } from './deliveryLedger.ts'
import {
  authorizePrivateDestination,
  isSourceExcluded,
  isSourcePermitted,
  normalizeSourceRef,
  validateAiTaskArgs,
  type AiTaskPolicy,
  type AutomationSourceReader,
} from './sources.ts'

export const AiTaskSampleSchema = z
  .object({
    key: z.string().trim().min(1).max(200),
    title: z.string().trim().min(1).max(240),
    summary: z.string().trim().max(1000).default(''),
    draft: z.string().trim().min(1).max(20_000),
    sourceRefs: z.array(z.string().trim().min(1).max(300)).min(1).max(20),
  })
  .strict()

export type AiTaskSampleItem = z.infer<typeof AiTaskSampleSchema>

const FinishTaskInputSchema = z
  .object({
    decision: z.enum(['deliver', 'quiet', 'failed']),
    reason: z.string().trim().min(1).max(1000),
    items: z.array(AiTaskSampleSchema).max(10).default([]),
  })
  .strict()

export interface AiTaskResult {
  outcome: RunOutcome
  mode: 'live' | 'trial'
  message: string
  checkedSources: string[]
  failedSources: { source: string; reason: string }[]
  samples: {
    key: string
    title: string
    summary: string
    draft: string
    sources: string[]
    destination: string
  }[]
  writtenPaths: string[]
  delivered: DeliveredItem[]
  suppressedEffects: string[]
  limits: {
    durationMs: number
    costUsd: number
    maxDurationSec: number
    maxCostUsd: number
  }
}

export interface RunAiTaskOptions {
  automationName: string
  brief: string
  args: Record<string, unknown>
  mode: 'live' | 'trial'
  notebookRoot: string
  now: PlainDateTime
  target?: string
  sourceReader: AutomationSourceReader
  deliveryLedger: AutomationDeliveryLedger
  /** Optional setup-only sources to verify they never leak into ongoing run permissions. */
  setupOnlySources?: readonly string[]
  /** Override resolved model (primarily for deterministic unit/E2E tests). */
  model?: ResolvedModel
  /** Override USD cost estimator for deterministic budget tests. */
  estimateCostUsd?: (records: readonly AIUsageRecord[]) => number
  signal?: AbortSignal
}

/**
 * Conservative USD cost estimate per token when a provider does not return exact billing.
 * Ensures `maxCostUsd` limits always stop runaway runs rather than failing open.
 */
export function estimateUsageCostUsd(records: readonly AIUsageRecord[]): number {
  let usd = 0
  for (const record of records) {
    const model = record.model.toLowerCase()
    const [inPerM, outPerM] =
      model.includes('haiku') || model.includes('mini') || model.includes('flash')
        ? [1, 5]
        : model.includes('sonnet') || model.includes('sol')
          ? [3, 15]
          : [15, 75]
    usd +=
      (record.input * inPerM +
        record.cacheRead * inPerM * 0.1 +
        record.cacheWrite * inPerM * 1.25 +
        record.output * outPerM) /
      1_000_000
  }
  return Math.round(usd * 1_000_000) / 1_000_000
}

function safeFileSlug(title: string): string {
  const cleaned = title
    .trim()
    .replace(/[^A-Za-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64)
  return cleaned || 'Draft'
}

function draftFileName(now: PlainDateTime, title: string, index: number): string {
  const hhmm = now.time.replace(':', '')
  const ss = String(index % 60).padStart(2, '0')
  return `${now.date}_${hhmm}${ss}_${safeFileSlug(title)}.md`
}

function renderPrivateDraftMarkdown(item: {
  automationName: string
  title: string
  summary: string
  draft: string
  sources: string[]
  created: string
}): string {
  const quotedSources = item.sources.map((src) => `  - ${JSON.stringify(src)}`).join('\n')
  return [
    '---',
    `created: ${item.created}`,
    `automation: ${item.automationName}`,
    'status: draft',
    'published: false',
    'sources:',
    quotedSources,
    '---',
    '',
    `# ${item.title}`,
    '',
    ...(item.summary ? [`> ${item.summary}`, ''] : []),
    item.draft.trim(),
    '',
  ].join('\n')
}

const PROMPT_FILE = new URL('./prompts/ai-task.prompt.md', import.meta.url).pathname

/**
 * Execute one bounded scheduled AI judgment task (`automations:ai-task`).
 * - Enforces explicit permitted sources & exclusions (setup-only context is never readable).
 * - Rechecks source access and private destination authority before consequential actions.
 * - Enforces duration and cost limits, aborting cleanly without partial writes.
 * - Uses `taskProfile('automation-run')`, independent from `automation-setup`.
 * - In `trial` mode, isolates all outputs and suppresses disk writes and delivery ledger mutations.
 */
export async function runAutomationAiTask(options: RunAiTaskOptions): Promise<AiTaskResult> {
  const startedAt = performance.now()
  const elapsedMs = () => Math.round(performance.now() - startedAt)
  const calcCost = options.estimateCostUsd ?? estimateUsageCostUsd

  const validated = validateAiTaskArgs(options.args, options.automationName, {
    setupOnlySources: options.setupOnlySources,
  })
  if (!validated.ok) {
    return {
      outcome: 'failed',
      mode: options.mode,
      message: validated.gaps.map((gap) => gap.detail).join(' '),
      checkedSources: [],
      failedSources: [],
      samples: [],
      writtenPaths: [],
      delivered: [],
      suppressedEffects: options.mode === 'trial' ? ['private-draft-write', 'delivery-ledger', 'schedule-state'] : [],
      limits: {
        durationMs: elapsedMs(),
        costUsd: 0,
        maxDurationSec: Number(options.args.maxDurationSec) || 120,
        maxCostUsd: Number(options.args.maxCostUsd) || 0.5,
      },
    }
  }

  const policy: AiTaskPolicy = validated.policy
  const suppressedEffects = options.mode === 'trial' ? ['private-draft-write', 'delivery-ledger', 'schedule-state'] : []

  // 1. Pre-flight authority check on every permitted source before spending tokens or running the model.
  const failedSources: { source: string; reason: string }[] = []
  for (const sourceRef of policy.sources) {
    const access = await options.sourceReader.checkAccess(sourceRef, policy)
    if (!access.ok) {
      failedSources.push({ source: sourceRef, reason: access.reason })
    }
  }
  if (failedSources.length > 0) {
    return {
      outcome: 'failed',
      mode: options.mode,
      message: failedSources.map((entry) => entry.reason).join(' '),
      checkedSources: [],
      failedSources,
      samples: [],
      writtenPaths: [],
      delivered: [],
      suppressedEffects,
      limits: {
        durationMs: elapsedMs(),
        costUsd: 0,
        maxDurationSec: policy.maxDurationSec,
        maxCostUsd: policy.maxCostUsd,
      },
    }
  }

  // Also verify private write destination authority up front when writing is enabled.
  if (policy.tools.includes('write-private-draft')) {
    const destCheck = await authorizePrivateDestination(options.notebookRoot, policy)
    if (!destCheck.ok) {
      return {
        outcome: 'failed',
        mode: options.mode,
        message: destCheck.reason,
        checkedSources: [],
        failedSources: [],
        samples: [],
        writtenPaths: [],
        delivered: [],
        suppressedEffects,
        limits: {
          durationMs: elapsedMs(),
          costUsd: 0,
          maxDurationSec: policy.maxDurationSec,
          maxCostUsd: policy.maxCostUsd,
        },
      }
    }
  }

  const previouslyDelivered = await options.deliveryLedger.list(options.automationName)
  const deliveredKeys = new Set(previouslyDelivered.map((entry) => normalizeDeliveryKey(entry.key)))
  const promptFile = await readPromptFile(PROMPT_FILE)
  const instructions = renderPromptFile(promptFile, PROMPT_FILE, {}).output

  const timeoutSignal = AbortSignal.timeout(policy.maxDurationSec * 1000)
  const abortSignal = options.signal ? AbortSignal.any([options.signal, timeoutSignal]) : timeoutSignal

  const model =
    options.model ?? resolveProfile(getProfile(taskProfile('automation-run')), { maxRetries: 0, maxOutputTokens: 6000 })

  const checkedSources = new Set<string>()
  const readRefs = new Set<string>()
  let finished: z.infer<typeof FinishTaskInputSchema> | undefined
  let budgetExceededMessage: string | undefined
  let latestStepRecords: AIUsageRecord[] = []

  const { records } = await runWithUsageSource('automations:ai-task', () =>
    measureUsage(async () => {
      const engine = new ChatEngine({
        model,
        maxSteps: policy.maxSteps,
        approvalHandler: async () => ({
          approved: false,
          reason: 'Scheduled AI tasks may only run their declared private read and drafting tools.',
        }),
      })

      engine.appendContextMessage(
        JSON.stringify({
          automation: options.automationName,
          mode: options.mode,
          now: `${options.now.date} ${options.now.time}`,
          permittedSources: policy.sources,
          excludedSources: policy.exclude,
          permittedTools: policy.tools,
          privateDestination: policy.destination,
          previouslyDeliveredCount: previouslyDelivered.length,
        }),
      )
      engine.appendUserMessage(
        policy.instructions || options.brief || 'Review the permitted sources and draft any standout new item.',
      )

      const tools: ToolSet = {
        ...(policy.tools.includes('read-sources')
          ? {
              read_permitted_source: tool({
                description:
                  'Read documents from one explicitly permitted source. Excluded or unpermitted paths are blocked.',
                inputSchema: z.object({ source: z.string().trim().min(1).max(300) }),
                execute: async ({ source }) => {
                  const normalized = normalizeSourceRef(source)
                  const result = await options.sourceReader.readSource(normalized, policy)
                  if (!result.ok) {
                    if (result.kind === 'access-lost') {
                      failedSources.push({ source: result.source, reason: result.reason })
                    }
                    return { ok: false, kind: result.kind, source: result.source, error: result.reason }
                  }
                  checkedSources.add(normalized)
                  for (const doc of result.documents) {
                    readRefs.add(normalizeSourceRef(doc.ref))
                  }
                  return {
                    ok: true,
                    source: normalized,
                    documents: result.documents,
                  }
                },
              }),
            }
          : {}),
        list_previously_delivered: tool({
          description: 'List previously delivered items so this run avoids repeating stories or ideas.',
          inputSchema: z.object({}),
          execute: async () =>
            previouslyDelivered.slice(0, 60).map((entry) => ({
              key: entry.key,
              title: entry.title,
              summary: entry.summary,
              sources: entry.sources,
              deliveredAt: entry.deliveredAt,
            })),
        }),
        finish_task: tool({
          description:
            'Conclude this run with decision "deliver", "quiet", or "failed", citing only permitted sources actually read.',
          inputSchema: FinishTaskInputSchema,
          execute: async (value) => {
            finished = value
            return { accepted: true, decision: value.decision }
          },
        }),
      }

      try {
        await engine.runTurn({
          abortSignal,
          instructions: [
            instructions,
            'Call finish_task alone as the final step. Never invent source material or claim external publication.',
          ],
          tools,
          toolApproval: {},
          stopAfterStep: ({ steps }) => {
            if (steps.at(-1)?.toolCalls.length !== 1) finished = undefined
            const providerName =
              typeof model.model === 'object' && 'provider' in model.model ? String(model.model.provider) : 'unknown'
            const modelId =
              typeof model.model === 'object' && 'modelId' in model.model ? String(model.model.modelId) : 'unknown'
            latestStepRecords = steps.map((step) => ({
              ts: `${options.now.date} ${options.now.time}`,
              source: 'automations:ai-task',
              provider: providerName,
              model: modelId,
              ...tokenUsageOf(step.usage),
            }))
            const spent = calcCost(latestStepRecords)
            if (spent > policy.maxCostUsd) {
              budgetExceededMessage = `Stopped after estimated spend ($${spent.toFixed(4)}) exceeded this automation's $${policy.maxCostUsd.toFixed(2)} limit.`
              return true
            }
            return Boolean(finished)
          },
        })
      } catch (err) {
        if (timeoutSignal.aborted) {
          budgetExceededMessage = `Stopped after exceeding this automation's ${policy.maxDurationSec}s duration limit.`
        } else if (!options.signal?.aborted) {
          throw err
        }
      }
    }),
  )

  const usageRecords = records.length > 0 ? records : latestStepRecords
  const costUsd = calcCost(usageRecords)
  const durationMs = elapsedMs()
  const limits = {
    durationMs,
    costUsd,
    maxDurationSec: policy.maxDurationSec,
    maxCostUsd: policy.maxCostUsd,
  }

  if (budgetExceededMessage || costUsd > policy.maxCostUsd) {
    return {
      outcome: 'failed',
      mode: options.mode,
      message:
        budgetExceededMessage ??
        `Stopped without saving because run cost ($${costUsd.toFixed(4)}) exceeded this automation's $${policy.maxCostUsd.toFixed(2)} limit.`,
      checkedSources: [...checkedSources],
      failedSources,
      samples: [],
      writtenPaths: [],
      delivered: [],
      suppressedEffects,
      limits,
    }
  }

  if (timeoutSignal.aborted || durationMs > policy.maxDurationSec * 1000) {
    return {
      outcome: 'failed',
      mode: options.mode,
      message: `Stopped without saving because run duration exceeded ${policy.maxDurationSec}s.`,
      checkedSources: [...checkedSources],
      failedSources,
      samples: [],
      writtenPaths: [],
      delivered: [],
      suppressedEffects,
      limits,
    }
  }

  // Dependent safety: if ANY permitted source lost access during the run, never deliver stale/partial output.
  if (failedSources.length > 0) {
    return {
      outcome: 'failed',
      mode: options.mode,
      message: failedSources.map((entry) => entry.reason).join(' '),
      checkedSources: [...checkedSources],
      failedSources,
      samples: [],
      writtenPaths: [],
      delivered: [],
      suppressedEffects,
      limits,
    }
  }

  if (!finished) {
    return {
      outcome: 'failed',
      mode: options.mode,
      message: 'The AI task ended without a clear decision. Nothing was saved or published.',
      checkedSources: [...checkedSources],
      failedSources: [],
      samples: [],
      writtenPaths: [],
      delivered: [],
      suppressedEffects,
      limits,
    }
  }

  if (finished.decision === 'failed') {
    return {
      outcome: 'failed',
      mode: options.mode,
      message: finished.reason,
      checkedSources: [...checkedSources],
      failedSources,
      samples: [],
      writtenPaths: [],
      delivered: [],
      suppressedEffects,
      limits,
    }
  }

  if (finished.decision === 'quiet' || finished.items.length === 0) {
    const checkedNote = checkedSources.size ? ` Checked ${[...checkedSources].join(', ')}.` : ''
    return {
      outcome: 'nothing',
      mode: options.mode,
      message: `${finished.reason}${checkedNote}`.trim(),
      checkedSources: [...checkedSources],
      failedSources: [],
      samples: [],
      writtenPaths: [],
      delivered: [],
      suppressedEffects,
      limits,
    }
  }

  // Validate every proposed item against source policy, exclusions, and previously delivered keys.
  const freshItems: {
    key: string
    title: string
    summary: string
    draft: string
    sources: string[]
    destination: string
  }[] = []
  let skippedDuplicates = 0

  for (const item of finished.items) {
    const normalizedKey = normalizeDeliveryKey(item.key || item.title)
    if (!normalizedKey) continue
    if (deliveredKeys.has(normalizedKey)) {
      skippedDuplicates++
      continue
    }

    const validSources = item.sourceRefs
      .map(normalizeSourceRef)
      .filter((ref) => !isSourceExcluded(ref, policy.exclude) && isSourcePermitted(ref, policy))
    if (!validSources.length) {
      return {
        outcome: 'failed',
        mode: options.mode,
        message: `Blocked output for "${item.title}" because it did not cite any permitted source.`,
        checkedSources: [...checkedSources],
        failedSources: [],
        samples: [],
        writtenPaths: [],
        delivered: [],
        suppressedEffects,
        limits,
      }
    }

    // Ensure the cited sources were actually read during this run if any reads occurred.
    const verifiedSources =
      readRefs.size > 0
        ? validSources.filter((ref) =>
            [...readRefs].some((read) => read === ref || read.startsWith(`${ref}/`) || ref.startsWith(`${read}/`)),
          )
        : validSources
    if (!verifiedSources.length) {
      return {
        outcome: 'failed',
        mode: options.mode,
        message: `Blocked output for "${item.title}" because its cited sources were not read during this run.`,
        checkedSources: [...checkedSources],
        failedSources: [],
        samples: [],
        writtenPaths: [],
        delivered: [],
        suppressedEffects,
        limits,
      }
    }

    deliveredKeys.add(normalizedKey)
    freshItems.push({
      key: normalizedKey,
      title: item.title,
      summary: item.summary,
      draft: item.draft,
      sources: verifiedSources,
      destination: policy.destination,
    })
  }

  if (freshItems.length === 0) {
    const checkedNote = checkedSources.size ? ` Checked ${[...checkedSources].join(', ')}.` : ''
    return {
      outcome: 'nothing',
      mode: options.mode,
      message:
        skippedDuplicates > 0
          ? `All candidate ideas were already delivered in earlier runs.${checkedNote}`
          : `${finished.reason}${checkedNote}`,
      checkedSources: [...checkedSources],
      failedSources: [],
      samples: [],
      writtenPaths: [],
      delivered: [],
      suppressedEffects,
      limits,
    }
  }

  // 2. Pre-commit authority recheck immediately before any consequential output action.
  for (const sourceRef of policy.sources) {
    const recheck = await options.sourceReader.checkAccess(sourceRef, policy)
    if (!recheck.ok) {
      return {
        outcome: 'failed',
        mode: options.mode,
        message: recheck.reason,
        checkedSources: [...checkedSources],
        failedSources: [{ source: sourceRef, reason: recheck.reason }],
        samples: [],
        writtenPaths: [],
        delivered: [],
        suppressedEffects,
        limits,
      }
    }
  }

  const destAuth = await authorizePrivateDestination(options.notebookRoot, policy)
  if (!destAuth.ok) {
    return {
      outcome: 'failed',
      mode: options.mode,
      message: destAuth.reason,
      checkedSources: [...checkedSources],
      failedSources: [],
      samples: [],
      writtenPaths: [],
      delivered: [],
      suppressedEffects,
      limits,
    }
  }

  // Trial mode: return isolated samples without writing files or mutating the delivery ledger.
  if (options.mode === 'trial') {
    return {
      outcome: 'acted',
      mode: 'trial',
      message: `Prepared ${freshItems.length} private sample draft${freshItems.length === 1 ? '' : 's'} without writing or recording delivery.`,
      checkedSources: [...checkedSources],
      failedSources: [],
      samples: freshItems,
      writtenPaths: [],
      delivered: [],
      suppressedEffects,
      limits,
    }
  }

  // Live mode: write private drafts atomically inside the authorized destination and record in the delivery ledger.
  const nowStamp = instantNow()
  const writtenPaths: string[] = []
  const toRecord: (Omit<DeliveredItem, 'deliveredAt'> & { deliveredAt: string })[] = []

  for (let index = 0; index < freshItems.length; index++) {
    const item = freshItems[index]!
    const fileName = draftFileName(options.now, item.title, index)
    const absPath = path.join(destAuth.dir, fileName)
    const relPath = normalizeSourceRef(path.join(policy.destination, fileName))
    const markdown = renderPrivateDraftMarkdown({
      automationName: options.automationName,
      title: item.title,
      summary: item.summary,
      draft: item.draft,
      sources: item.sources,
      created: options.now.date,
    })
    const temp = `${absPath}.tmp`
    await outputFile(temp, markdown)
    await rename(temp, absPath)
    writtenPaths.push(relPath)
    toRecord.push({
      key: item.key,
      title: item.title,
      summary: item.summary,
      sources: item.sources,
      outputPath: relPath,
      deliveredAt: nowStamp,
      ...(options.target ? { target: options.target } : {}),
    })
  }

  const recorded = await options.deliveryLedger.record(options.automationName, toRecord)
  const newlyDelivered = recorded.slice(0, toRecord.length)

  return {
    outcome: 'acted',
    mode: 'live',
    message: `Drafted ${freshItems.length} private item${freshItems.length === 1 ? '' : 's'} to ${policy.destination}.`,
    checkedSources: [...checkedSources],
    failedSources: [],
    samples: freshItems,
    writtenPaths,
    delivered: newlyDelivered,
    suppressedEffects: [],
    limits,
  }
}
