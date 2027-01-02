import { join } from 'node:path'
import { z } from 'zod'
import type * as Config from '#config'
import { boot, hash, withLock } from '#lib/jobs/files.ts'
import type { Installation } from '#lib/upgrade/state.ts'
import { modelsConnected } from '#shared/ai/sharedInference.ts'
import { epochMillisecondsNow } from '#universal/dates/nbdt/mod.ts'
import { assistance, needsHost, operationalIssues, recordRepair, stalledRepair, type Assistance } from './health.ts'

const digest = z.string().regex(/^[a-f0-9]{64}$/)
export const diagnostics = z.strictObject({
  version: digest,
  revision: z
    .string()
    .regex(/^[a-f0-9]{40}$/)
    .optional(),
  localService: z.boolean(),
  inferenceSocket: z.boolean(),
  codexSocket: z.boolean(),
  interruptedMissions: z.number().int().min(0).max(6).optional(),
})
export type Diagnostics = z.infer<typeof diagnostics>
const action = z.enum(['inspect', ...assistance.options])

// Use the official guest installation even if a private service has broken its HTTP handlers.
// No shell, command text, file paths, permissions or credentials supplied by either model.
export async function rescueRequest(
  command: (args: string[], timeout: number) => Promise<string>,
  id: string,
  step: Assistance | 'inspect',
  version?: string,
) {
  const { vmName } = await import('../runtime.ts')
  const output = await command(
    [
      'exec',
      '--name',
      vmName,
      '--user',
      'sky',
      '--env',
      'HOME=/home/sky',
      '--',
      '/home/sky/.bun/bin/bun',
      '--no-env-file',
      '/home/sky/sky-app/src/lib/agents/maintenance/rescue.ts',
      digest.parse(id),
      action.parse(step),
      ...(step === 'inspect' ? [] : [digest.parse(version)]),
    ],
    10_000,
  )
  if (output.length > 1024) throw new Error('Invalid recovery response.')
  return diagnostics.nullable().parse(JSON.parse(output))
}

export async function rescueGuest(
  config: typeof Config,
  install: Installation,
  id: string,
  step: Assistance | 'inspect',
  version?: string,
) {
  const { managedGuest } = await import('../managedGuest.ts')
  const { paused } = await import('#lib/upgrade/gate.ts')
  const { gitText } = await import('#lib/upgrade/git.ts')
  const { readHeartbeat } = await import('../heartbeat.ts')
  const { runningLocalService, retireLocalService } = await import('./localSky.ts')
  const { recentAgentMissions } = await import('../work/terminalAssignment.ts')
  const { turnLock } = await import('../agentTurn.ts')
  const { createAssignmentStore } = await import('../work/runtime.ts')
  const local = config.DIR_SKY_LOCAL
  if (!install.headless || !managedGuest() || paused(install.root)) return null
  return withLock(
    turnLock(createAssignmentStore(config)),
    async () => {
      const issue = (await operationalIssues(local)).find((item) => item.id === id)
      if (!issue || !(needsHost(issue.repair) || stalledRepair(issue, epochMillisecondsNow()))) return null
      const active = await readHeartbeat(config)
      if (active?.status !== 'active' || paused(install.root)) return null
      const [pid, revision, inferenceSocket, codexSocket, missions] = await Promise.all([
        runningLocalService(install),
        gitText(install.code, 'rev-parse', 'HEAD').catch(() => undefined),
        modelsConnected(join(local, 'inference.sock')),
        modelsConnected(join(local, 'codex.sock')),
        recentAgentMissions(local).catch(() => undefined),
      ])
      const result = diagnostics.parse({
        version: hash(JSON.stringify([id, issue.repair, active.revision, boot, pid, revision])),
        revision,
        localService: !!pid,
        inferenceSocket,
        codexSocket,
        interruptedMissions: missions?.filter((m) => m.outcome === 'interrupted').length,
      })
      if (step === 'inspect') return result
      const current = await readHeartbeat(config)
      if (
        version !== result.version ||
        current?.status !== 'active' ||
        current.revision !== active.revision ||
        paused(install.root)
      )
        return null
      if (step === 'official' && (!pid || !(await retireLocalService(install, pid)))) return null
      const accepted = await recordRepair(local, issue, {
        phase: step === 'official' ? 'verifying' : 'guided',
        help: step,
        at: epochMillisecondsNow(),
      })
      return accepted ? result : null
    },
    false,
  )
}

if (import.meta.main) {
  const config = await import('#config')
  const { currentInstallation } = await import('#lib/upgrade/current.ts')
  const id = digest.parse(process.argv[2])
  const step = action.parse(process.argv[3])
  const result = await rescueGuest(config, currentInstallation(), id, step, process.argv[4])
  console.log(JSON.stringify(result))
}
