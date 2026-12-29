import { AsyncLocalStorage } from 'node:async_hooks'
import { appendFile, mkdir } from 'node:fs/promises'
import * as os from 'node:os'
import * as path from 'node:path'
import type { LanguageModelV4GenerateResult, LanguageModelV4Usage } from '@ai-sdk/provider'
import type { FinishReason, LanguageModelMiddleware } from 'ai'
import { DIR_USER_DATA } from '#config'
import type { TokenUsage } from '#universal/ai/tokenUsage.ts'
import { ZonedDateTime } from '#universal/dates/nbdt/mod.ts'
import { withResponseOptions } from './responseOptions.ts'

/**
 * Persistent JSONL record of every model call's token counts, beside the
 * error log. Nothing in the pipeline read `usage` before this: a mission's
 * cost, a chat's cache share, a summary command's spend were all invisible
 * until the invoice. Every call appends one line here — model, source, the
 * four counts — through a middleware on every resolved model, so no call
 * site has to remember. `sky ai:usage` rolls the day up.
 *
 * Inspect with: tail -20 <userDataDir>/logs/ai-usage.jsonl | jq
 */
export const AI_USAGE_LOG_PATH = path.join(DIR_USER_DATA, 'logs', 'ai-usage.jsonl')

/** Home-relative form of the log path for terminal display. */
export const AI_USAGE_LOG_DISPLAY = AI_USAGE_LOG_PATH.startsWith(os.homedir())
  ? `~${AI_USAGE_LOG_PATH.slice(os.homedir().length)}`
  : AI_USAGE_LOG_PATH

export interface AIUsageRecord extends TokenUsage {
  /** Notebook-zone timestamp, `YYYY-MM-DD HH:MM Zone` */
  ts: string
  /** The command running when the call was made (`ai:chat`, `google:agent`), or the process when none was */
  source: string
  provider: string
  /** The model id as the provider knows it */
  model: string
  /** A successful API request can end at the output limit before producing any text. */
  finishReason?: FinishReason
  /** Parts of the billed output, when reported. */
  reasoningTokens?: number
  textTokens?: number
}

// The command a model call belongs to, carried across awaits. The command
// service sets it for every command it runs, the CLI runner for the
// top-level one, and the chat routes for a turn — so a mission called as a
// chat tool records as the mission, and the chat's own calls as the chat.
const sourceStore = new AsyncLocalStorage<string>()
const captures = new AsyncLocalStorage<AIUsageRecord[]>()

/** Measure just this operation without reading the user's usage history or changing normal accounting. */
export async function measureUsage<T>(operation: () => Promise<T>) {
  const records: AIUsageRecord[] = []
  const value = await captures.run(records, operation)
  return { value, records }
}

export function runWithUsageSource<T>(source: string, fn: () => T): T {
  return sourceStore.run(source, fn)
}

/** The command in whose name the current call is made, else the process kind. */
export function currentUsageSource(): string {
  return sourceStore.getStore() ?? (process.argv[1]?.endsWith('command-runner.ts') ? 'cli' : 'service')
}

/** Append one call's counts. Never throws — the record must not break the call it observes. */
export async function logAIUsage(record: AIUsageRecord): Promise<void> {
  try {
    await mkdir(path.dirname(AI_USAGE_LOG_PATH), { recursive: true })
    await appendFile(AI_USAGE_LOG_PATH, JSON.stringify(record) + '\n', 'utf8')
  } catch {
    // Swallow: a broken log file must never take down a model call
  }
}

/**
 * Record each provider request. When a reply takes two requests, pass the original prompt size
 * alongside combined usage so consumers can distinguish context size from billed tokens.
 */
export function usageMeter(
  profile: { provider: string; model: string },
  sink: (record: AIUsageRecord) => void | Promise<void> = logAIUsage,
): LanguageModelMiddleware {
  const record = ({ usage, finishReason }: Pick<LanguageModelV4GenerateResult, 'usage' | 'finishReason'>) => {
    const usageRecord: AIUsageRecord = {
      ts: ZonedDateTime.now().toString(),
      source: currentUsageSource(),
      provider: profile.provider,
      model: profile.model,
      input: usage.inputTokens.noCache ?? 0,
      cacheRead: usage.inputTokens.cacheRead ?? 0,
      cacheWrite: usage.inputTokens.cacheWrite ?? 0,
      output: usage.outputTokens.total ?? 0,
      finishReason: finishReason?.unified,
      reasoningTokens: usage.outputTokens.reasoning,
      textTokens: usage.outputTokens.text,
    }
    captures.getStore()?.push(usageRecord)
    void sink(usageRecord)
  }
  // Charge the first response at the cutoff even if the continuation later fails or is canceled.
  // The SDK receives combined usage for the step. The log records the two physical requests separately.
  function measurement() {
    let prompt: number | undefined
    let suffix: LanguageModelV4Usage | undefined
    const run = <T>(call: () => T) =>
      withResponseOptions(
        {
          onPartUsage(part, usage) {
            if (part === 'prefix') {
              prompt = usage.inputTokens.total
              record({ usage, finishReason: { unified: 'length', raw: undefined } })
            } else suffix = usage
          },
        },
        call,
      )
    function finish<T extends Pick<LanguageModelV4GenerateResult, 'usage' | 'finishReason'>>(result: T): T {
      if (prompt === undefined) {
        record(result)
        return result
      }
      if (suffix) record({ ...result, usage: suffix })
      return { ...result, usage: { ...result.usage, raw: { ...result.usage.raw, skyPromptTokens: prompt } } }
    }
    return { run, finish }
  }

  return {
    wrapGenerate: async ({ doGenerate }) => {
      const meter = measurement()
      return meter.finish(await meter.run(doGenerate))
    },
    wrapStream: async ({ doStream }) => {
      const meter = measurement()
      const { stream, ...rest } = await meter.run(doStream)
      type Part = typeof stream extends ReadableStream<infer P> ? P : never
      const metered = stream.pipeThrough(
        new TransformStream<Part, Part>({
          transform(part, controller) {
            controller.enqueue(part.type === 'finish' ? meter.finish(part) : part)
          },
        }),
      )
      return { ...rest, stream: metered }
    },
  }
}
