import { join } from 'node:path'
import { CodexServerClosed } from '#lib/coding/codexServer.ts'
import { readJson, writeJson } from '#lib/jobs/files.ts'
import { requestBroker } from '../broker/client.ts'
import {
  fallbackDetail,
  fallbackReason,
  harnessFallback,
  type FallbackReason,
  type HarnessFallback,
} from '../broker/protocol.ts'
import { CodexInstallError } from './codexInstall.ts'
import type { TerminalProgress } from './mod.ts'
import type { TerminalResult } from './outcome.ts'

/** Only a failure of the harness itself can switch providers. A tool result, permission
 * decision, shared budget or message in model output cannot trigger a second execution. */
export class CodexUnavailable extends Error {
  constructor(
    readonly reason: FallbackReason,
    message: string,
    readonly relay?: HarnessFallback['relay'],
  ) {
    super(message)
  }
}

type Cause = Pick<HarnessFallback, 'reason' | 'relay'>
const savedCause = harnessFallback
  .pick({ reason: true, relay: true })
  .or(fallbackReason.transform((reason) => ({ reason })))

async function report(cause: Cause, phase: HarnessFallback['phase'], progress?: TerminalProgress) {
  const notice: HarnessFallback = { op: 'harness.fallback', ...cause, phase }
  try {
    progress?.(fallbackDetail(notice))
  } catch {
    // A closed progress stream must not discard the result or prevent the owner notification.
  }
  // Use the independent broker connection. A missing owner must not strand a local recovery.
  await requestBroker(notice, AbortSignal.timeout(2000)).catch(() => {})
}

export function withPiFallback(
  folder: string,
  signal: AbortSignal,
  progress: TerminalProgress | undefined,
  codex: () => Promise<TerminalResult>,
  pi: () => Promise<TerminalResult>,
): Promise<TerminalResult> {
  return recoverWithPi(signal, codex, pi, (result) => result.outcome, { folder, progress })
}

/** A migration always restages from scratch. Only resumable terminal jobs persist their choice of harness. */
export async function recoverWithPi<T>(
  signal: AbortSignal,
  codex: () => Promise<T>,
  pi: () => Promise<T>,
  outcome: (result: T) => HarnessFallback['phase'],
  job?: { folder: string; progress?: TerminalProgress },
): Promise<T> {
  signal.throwIfAborted()
  // An interrupted Pi takeover resumes its own session. New jobs still start with Codex.
  const file = job && join(job.folder, 'fallback.json')
  let cause: Cause | null = file ? savedCause.nullable().parse(await readJson(file)) : null
  signal.throwIfAborted()
  if (!cause) {
    try {
      return await codex()
    } catch (error) {
      signal.throwIfAborted()
      if (error instanceof CodexUnavailable)
        cause = { reason: error.reason, ...(error.relay && { relay: error.relay }) }
      else if (error instanceof CodexInstallError || error instanceof CodexServerClosed) cause = { reason: 'cli' }
      else throw error
      if (file) await writeJson(file, cause.relay ? cause : cause.reason, undefined, { sync: true })
    }
  }
  signal.throwIfAborted()
  await report(cause, 'started', job?.progress)
  let phase: HarnessFallback['phase'] = 'failed'
  try {
    signal.throwIfAborted()
    const result = await pi()
    signal.throwIfAborted()
    phase = outcome(result)
    return result
  } finally {
    await report(cause, signal.aborted ? 'interrupted' : phase, job?.progress)
  }
}
