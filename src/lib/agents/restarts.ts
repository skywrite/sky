import { Database } from 'bun:sqlite'
import { rm } from 'node:fs/promises'
import * as path from 'node:path'
import { z } from 'zod'
import { isProcessAlive, readJson, writeJson } from '#lib/jobs/files.ts'
import type { JobRecord } from '#lib/jobs/mod.ts'
import { stateDir, vmName, type MachineInfo, type Operation, type Roots } from './runtime.ts'

const hour = 60 * 60_000
const pause = 5 * 60_000

/** When Sky started a VM again by itself, the latest time last. The owner's own Start or Stop clears this. */
interface Restarts {
  at: number[]
  gaveUp?: boolean
}

const file = (roots: Roots) => path.join(roots.DIR_SKY_LOCAL, 'restarts.json')
export const readRestarts = async (roots: Roots): Promise<Restarts> =>
  (await readJson<Restarts>(file(roots))) ?? { at: [] }
export const saveRestarts = (roots: Roots, restarts: Restarts) => writeJson(file(roots), restarts)
export const clearRestarts = (roots: Roots) => rm(file(roots), { force: true })

/** The guest can ask only for its own reboot. No guest-supplied value becomes a command or a path. */
export async function rebootRequest(command: (args: string[], timeout: number) => Promise<string>) {
  try {
    const result = await command(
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
        '/home/sky/sky-app/src/lib/agents/maintenance/recovery.ts',
      ],
      5000,
    )
    return z.uuid().safeParse(result.trim()).data
  } catch {
    // Older guests cannot request a reboot. A failed probe alone never warrants a stop.
    return undefined
  }
}

/**
 * Whether a VM went down by itself. SmolVM clears the process number of a machine that somebody stopped, in Sky or in a
 * terminal. The number stays when the process just ended, as it does in a crash and when the Mac shuts down.
 */
export function wentDown(
  job: Pick<JobRecord<void, Operation>, 'status' | 'input'> | null,
  vm: MachineInfo | null | undefined,
  { at }: Restarts,
) {
  if (!job || job.input.action === 'stop' || vm?.state !== 'stopped') return false
  // A failed start can clear the number too. Sky repeats its own attempts and leaves the owner's to them.
  return job.status === 'failed' ? at.length > 0 : job.status === 'complete' && vm.pid != null
}

/** Two restarts within an hour are enough. The third time, the owner has to look at it. */
export function nextStep({ at }: Restarts, now: number): 'start' | 'wait' | 'give up' {
  const recent = at.filter((time) => now - time < hour)
  if (recent.length > 1) return 'give up'
  return recent.some((time) => now - time < pause) ? 'wait' : 'start'
}

/**
 * Let a VM start whose old process number now belongs to another program, as can happen after the Mac restarts.
 * SmolVM reports that VM as stopped, because it compares the start times. But up to 1.45 its start only looks at the
 * number and refuses, and no command clears it. Once the record itself says "stopped", the start compares the times too,
 * so write down what SmolVM reports.
 */
export async function releaseNumber(
  roots: Roots,
  { state, pid }: MachineInfo,
  command: (args: string[]) => Promise<string>,
) {
  if (state !== 'stopped' || !pid || !isProcessAlive(pid)) return
  const folder = (await command(['data-dir', '--name', vmName])).trim()
  const file = path.join(stateDir(roots), 'Library/Application Support/smolvm/server/smolvm.db')
  using records = new Database(file, { readwrite: true })
  records.run('PRAGMA busy_timeout = 2000')
  records.run(
    `UPDATE vms SET data = CAST(json_set(CAST(data AS TEXT), '$.state', 'stopped') AS BLOB)
     WHERE name = ? AND json_extract(CAST(data AS TEXT), '$.pid') = ?`,
    [vmName, pid],
  )
  await rm(path.join(folder, 'agent.pid'), { force: true })
}
