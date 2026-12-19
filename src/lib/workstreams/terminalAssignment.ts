import { join } from 'node:path'
import { z } from 'zod'
import { delegateToTerminalAgent, type TerminalHarness, type TerminalMission } from '#lib/agents/terminal/mod.ts'
import { atomicWrite, hash, readOptional } from '#lib/outbox/files.ts'
import type { WorkstreamStore } from './store.ts'
import { WorkstreamError, type WorkstreamRecord } from './types.ts'

const receipt = z.strictObject({
  key: z.string(),
  attempt: z.number().int().nonnegative(),
  report: z.string().trim().min(1).max(24000).optional(),
})

export type AssignmentTerminal = ReturnType<typeof assignmentTerminal>

/** The project run lock serializes this receipt. A lost response must never repeat VM effects.
 * Owner feedback starts a new brief. An explicit Retry can restart an interrupted attempt,
 * but a completed report survives retries of the writer and independent checker. */
export function assignmentTerminal(
  store: Pick<WorkstreamStore, 'stateDir' | 'get' | 'getGrant'>,
  work: WorkstreamRecord,
  grantRevision: string,
  run: TerminalHarness = delegateToTerminalAgent,
) {
  const { requestHash, retries } = work.assignment!
  const revision = work.history.findLast((entry) => entry.kind === 'revise' && entry.actor === 'human')?.id
  const key = hash(JSON.stringify([work.id, requestHash, revision]))
  const file = join(store.stateDir, work.id + '.terminal.json')
  let report: string | undefined
  async function previous() {
    const raw = await readOptional(file)
    if (raw === undefined) return
    const saved = receipt.parse(JSON.parse(raw))
    if (saved.key !== key) return
    if (saved.report) {
      report = saved.report
      return report
    }
    if (saved.attempt >= retries)
      throw new WorkstreamError(
        'Terminal work stopped before reporting. Inspect the VM for partial changes before selecting Retry.',
      )
  }
  return {
    previous,
    evidence() {
      return report ? [{ id: 'terminal-report', content: report, version: hash(report) }] : []
    },
    async delegate(mission: TerminalMission, signal: AbortSignal) {
      const saved = await previous()
      if (saved) return saved
      const revoked = new AbortController()
      const active = AbortSignal.any([signal, revoked.signal])
      const check = async () => {
        const [latest, grant] = await Promise.all([store.get(work.id), store.getGrant(work.id)])
        if (
          latest?.state !== 'active' ||
          latest.revision !== work.revision ||
          grant.revision !== grantRevision ||
          grant.mode === 'off'
        )
          throw new WorkstreamError('Terminal work stopped because the assignment or its permissions changed.')
      }
      await check()
      active.throwIfAborted()
      await atomicWrite(file, JSON.stringify({ key, attempt: retries }), { sync: true })
      const watch = setInterval(() => void check().catch((error) => revoked.abort(error)), 1000)
      try {
        const result = await run(mission, active)
        active.throwIfAborted()
        await check()
        active.throwIfAborted()
        await atomicWrite(file, JSON.stringify({ key, attempt: retries, report: result }), { sync: true })
        report = result
        return report
      } catch (error) {
        if (revoked.signal.aborted) throw revoked.signal.reason
        const reason = signal.aborted
          ? 'Time expired.'
          : error instanceof Error
            ? error.message
            : 'Pi could not finish.'
        throw new WorkstreamError(
          'Terminal work stopped. ' + reason + ' Inspect the VM for partial changes before selecting Retry.',
        )
      } finally {
        clearInterval(watch)
      }
    },
  }
}
