import { join } from 'node:path'
import { CodexServerClosed } from '#lib/coding/codexServer.ts'
import { readJson, writeJson } from '#lib/jobs/files.ts'
import { requestBroker } from '../broker/client.ts'
import { fallbackDetail, fallbackReason, type FallbackReason, type HarnessFallback } from '../broker/protocol.ts'
import { CodexInstallError } from './codexInstall.ts'
import type { TerminalProgress } from './mod.ts'
import type { TerminalResult } from './outcome.ts'

/** Only a failure of the harness itself can switch providers. A tool result, permission
 * decision, shared budget or message in model output cannot trigger a second execution. */
export class CodexUnavailable extends Error {
  constructor(
    readonly reason: FallbackReason,
    message: string,
  ) {
    super(message)
  }
}

async function report(reason: FallbackReason, phase: HarnessFallback['phase'], progress?: TerminalProgress) {
  const notice: HarnessFallback = { op: 'harness.fallback', reason, phase }
  try {
    progress?.(fallbackDetail(notice))
  } catch {
    // A closed progress stream must not discard the result or prevent the owner notification.
  }
  // Use the independent broker connection. A missing owner must not strand a local recovery.
  await requestBroker(notice, AbortSignal.timeout(2000)).catch(() => {})
}

export async function withPiFallback(
  folder: string,
  signal: AbortSignal,
  progress: TerminalProgress | undefined,
  codex: () => Promise<TerminalResult>,
  pi: () => Promise<TerminalResult>,
): Promise<TerminalResult> {
  signal.throwIfAborted()
  // An interrupted Pi takeover resumes its own session. New jobs still start with Codex.
  const file = join(folder, 'fallback.json')
  let reason = fallbackReason.nullable().parse(await readJson(file))
  signal.throwIfAborted()
  if (!reason) {
    try {
      return await codex()
    } catch (error) {
      signal.throwIfAborted()
      if (error instanceof CodexUnavailable) reason = error.reason
      else if (error instanceof CodexInstallError || error instanceof CodexServerClosed) reason = 'cli'
      else throw error
      await writeJson(file, reason, undefined, { sync: true })
    }
  }
  signal.throwIfAborted()
  await report(reason, 'started', progress)
  let phase: HarnessFallback['phase'] = 'failed'
  try {
    signal.throwIfAborted()
    const result = await pi()
    signal.throwIfAborted()
    phase = result.outcome
    return result
  } finally {
    await report(reason, signal.aborted ? 'interrupted' : phase, progress)
  }
}
