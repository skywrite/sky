import { join } from 'node:path'
import { hash, readOptional } from '#lib/outbox/files.ts'
import { revision } from '#lib/upgrade/git.ts'
import { readPlan } from '#lib/upgrade/plan.ts'
import { checkpoint, policy, type Installation } from '#lib/upgrade/state.ts'
import { history } from '#lib/upgrade/status.ts'
import { createAppsStore } from '#lib/views/apps.ts'
import { agentIdentity, readSkyConfigFile } from '#shared/config/loader.ts'
import { agentAppIndex, appLocal, readRegistration } from './appRegistry.ts'
import { appWorkspaceKey, type UpgradeWake } from './appWake.ts'
import { workPolicy } from './managedGuest.ts'
import { agentKey } from './types.ts'
import { agentWorkspaceKey, assignmentWorkspaceKey } from './work/assignmentWorkspace.ts'
import type { AssignmentStore } from './work/store.ts'

/** Read the verified plan, never a rehearsal, a code-only boot, or a rolled-back release. */
export async function pendingUpgradeWakes(install: Installation, store: AssignmentStore): Promise<UpgradeWake[]> {
  const local = appLocal(store)
  if (!install.headless || !local || !workPolicy(store.agentConfigFile).initiative) return []
  const identity = agentIdentity(readSkyConfigFile(store.agentConfigFile)?.parsed.agent)
  if (!identity || !(await policy(install)).migrate) return []
  const key = identity.folder ?? agentKey(identity.name)
  const event = (await history(install)).find(({ phase }) => phase === 'updated' || phase === 'restored')
  if (event?.phase !== 'updated' || event.migratePending || !event.plan || !event.target) return []
  const target = event.target
  if ((await checkpoint(install)) !== target) return []
  const plan = await readPlan(install, event.plan)
  if (plan.range.target !== target || !plan.improvements?.length || plan.assessment.decisions.length) return []
  const apps = agentAppIndex(createAppsStore(join(store.stateDir, 'apps')), key, local)
  const wakes: UpgradeWake[] = []
  for (const [i, item] of plan.improvements.entries()) {
    if (item.key !== key) continue
    const { app, opportunity, evidence } = item
    const token = hash(JSON.stringify([plan.id, i]))
    const file = join(install.state, 'improvements', token)
    if ((await readOptional(file + '.ack')) === token) continue
    const wake: UpgradeWake = { slug: app, file, token, improvement: { target, app, opportunity, evidence } }
    if (app !== null) {
      // The harness cannot choose which work runs. Resolve and recheck ownership against the current registration.
      const current = await apps.get(app).catch(() => undefined)
      if (!current || current.revision !== item.revision) continue
      wake.workId = current.workId
      if (current.runtime === 'server') {
        const server = await readRegistration(local, app).catch(() => undefined)
        if (!server || server.revision !== item.revision) continue
        wake.workspace = appWorkspaceKey(server.spec)
        if (!wake.workspace || (!wake.workId && wake.workspace !== agentWorkspaceKey)) continue
      } else if (wake.workId) {
        const work = await store.get(wake.workId)
        if (!work?.assignment) continue
        wake.workspace = assignmentWorkspaceKey(work.id, work.assignment.requestHash)
      }
    }
    wakes.push(wake)
  }
  if (wakes.length && (await revision(install.code, 'HEAD'))?.sha !== target) return []
  return wakes
}
