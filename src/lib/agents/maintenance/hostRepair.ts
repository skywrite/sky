import { join } from 'node:path'
import { z } from 'zod'
import { ownerAlive, ownerToken, readJson, withLock, writeJson } from '#lib/jobs/files.ts'
import { epochMillisecondsNow } from '#universal/dates/nbdt/mod.ts'
import { plans } from '../resources.ts'
import { assistance, failureThreshold, needsHost, type Assistance } from './health.ts'
import type { Incident } from './report.ts'
import type { Diagnostics } from './rescue.ts'

export const recoveryChoice = z.strictObject({ action: z.enum([...assistance.options, 'blocked']) })
type Choice = z.infer<typeof recoveryChoice>['action']
type Evidence = Diagnostics & {
  shared: boolean
  connected: boolean
  limitReached: boolean
  codex: boolean
  codexConnected: boolean
}
export type DiagnoseRecovery = (
  brief: string,
  inspect: () => Promise<Omit<Evidence, 'version'>>,
  signal: AbortSignal,
) => Promise<Choice>
export type HostPhase = 'queued' | 'investigating' | 'applied' | 'blocked' | 'unavailable' | 'limit' | 'attention'
type Receipt = { registration: string; id: string; at: number; phase: HostPhase; attempts: number; owner?: string }
type Case = { local: string; registration: string; item: Incident }
type Host = {
  minutes?: number
  inspect: () => Promise<Evidence | null>
  apply: (action: Assistance, observed: Evidence) => Promise<boolean>
}
const file = (local: string) => join(local, 'agent-recovery.json')
const minute = 60_000

export function escalated(item: Incident) {
  return item.state !== 'verified' && (item.stalled || needsHost(item.repair))
}

export async function hostPhase({ local, registration, item }: Case, now: number) {
  const recent = (await readJson<Receipt[]>(file(local)))?.filter((r) => r.registration === registration) ?? []
  const saved = recent.find((r) => r.id === item.id)
  if (!saved) return recent.some((r) => now - r.at < minute) ? 'queued' : undefined
  if (saved.phase === 'limit' && now - saved.at >= minute) return
  if (saved.phase === 'unavailable') {
    if (now - saved.at >= minute * Math.min(60, 2 ** saved.attempts)) return
    if (saved.attempts >= failureThreshold) return 'attention'
  }
  // A new service may take over a lost investigation. The separate lock protects a live one.
  if (saved.phase === 'investigating' && (!saved.owner || !ownerAlive(saved.owner))) return
  return saved.phase
}

/** Called after releasing the profile lock. No guest text, terminal tools or shared inference reach the owner session. */
export async function recoverOnHost(
  incident: Case,
  host: Host,
  diagnose: DiagnoseRecovery = async (...args) => (await import('../terminal/pi.ts')).diagnoseRecovery(...args),
  now = epochMillisecondsNow,
) {
  const { local, registration, item } = incident
  if (!escalated(item)) return
  const path = file(local)
  return withLock(
    path + '.lock',
    async () => {
      if (await hostPhase(incident, now())) return
      const previous = (await readJson<Receipt[]>(path))?.filter((r) => r.registration === registration) ?? []
      const attempts = (previous.find((r) => r.id === item.id)?.attempts ?? 0) + 1
      const others = previous.filter((r) => r.id !== item.id).slice(-31)
      const save = (phase: HostPhase) =>
        writeJson(
          path,
          [
            ...others,
            {
              registration,
              id: item.id,
              at: now(),
              attempts: phase === 'limit' ? 0 : attempts,
              phase,
              ...(phase === 'investigating' && { owner: ownerToken() }),
            },
          ],
          undefined,
          { sync: true },
        )
      const signal = AbortSignal.timeout((host.minutes ?? plans.Standard.work.minutes) * minute)
      try {
        const evidence = await host.inspect()
        if (!evidence) return
        if (evidence.limitReached) return save('limit')
        await save('investigating')
        const { component, attempts: failures, code, signals } = item
        const brief = JSON.stringify({
          component,
          failures,
          code,
          signals,
          repair: item.repair?.phase ?? 'not_started',
        })
        let inspected = false
        const choice = await diagnose(
          brief,
          async () => {
            inspected = true
            const { version: _, ...observations } = evidence
            return observations
          },
          signal,
        )
        signal.throwIfAborted()
        if (!inspected) throw new Error('No inspection.')
        if (
          choice === 'blocked' ||
          (choice === 'official' && !evidence.localService) ||
          (choice === 'reconnect' &&
            !(
              (evidence.shared && (!evidence.connected || !evidence.inferenceSocket)) ||
              (evidence.codex && (!evidence.codexConnected || !evidence.codexSocket))
            ))
        )
          return save('blocked')
        if (await host.apply(assistance.parse(choice), evidence)) return save('applied')
        return save('unavailable')
      } catch {
        await save('unavailable')
      }
    },
    false,
  )
}
