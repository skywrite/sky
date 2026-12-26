import * as path from 'node:path'
import * as config from '#config'
import { createProcessJob } from '#lib/jobs/mod.ts'
import { workstreamStoragePaths } from '#lib/workstreams/storagePaths.ts'

/** One bounded pass through the existing Projects queue. The workload lock coalesces
 * concurrent scheduled scans and owner feedback, including after a service restart. */
export async function wakeAgentProjects(local: typeof config, now: string) {
  const { createWorkstreamsRuntime } = await import('#lib/workstreams/runtime.ts')
  const runtime = createWorkstreamsRuntime(local)
  if ((await runtime.automation())?.status !== 'active' || !runtime.agentWorkload()) return
  const { scanWorkstreams } = await import('#lib/workstreams/runner.ts')
  return scanWorkstreams({ ...runtime, now, assignmentsOnly: true, limit: 2, maxDurationMs: 2 * 60_000 })
}

type Wake = { now: string; stateDir: string }

export default async function runWake({ now, stateDir }: Wake) {
  if (workstreamStoragePaths(config).stateDir !== stateDir)
    throw new Error('The agent workspace changed before Projects could start.')
  return (await wakeAgentProjects(config, now))?.outcome ?? 'inactive'
}

/** The time budget applies between attempts. A single attempt may take much longer
 * than a Heartbeat interval, so acknowledge the handoff after the worker starts. */
export function projectWake(local: typeof config) {
  const { stateDir } = workstreamStoragePaths(local)
  const worker = createProcessJob<Wake, Awaited<ReturnType<typeof runWake>>>({
    dir: path.join(stateDir, 'jobs', 'wake-projects'),
    module: import.meta.url,
    cwd: local.DIR_CODE_SRC,
    env: {
      HOME: local.DIR_HOME,
      SKY_DIR: local.DIR_BASE,
      SKY_DATA_DIR: local.DIR_USER_DATA,
      SKY_CODE_DIR: local.DIR_CODE,
    },
  })
  return { start: (now: string) => worker.start({ now, stateDir }), wait: worker.wait }
}
