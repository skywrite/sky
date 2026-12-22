import { Database } from 'bun:sqlite'
import { rm } from 'node:fs/promises'
import * as path from 'node:path'
import { isProcessAlive } from '#lib/jobs/files.ts'
import { stateDir, vmName, type MachineInfo, type Roots } from './runtime.ts'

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
