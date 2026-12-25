import { mkdir, writeFile } from 'node:fs/promises'
import * as path from 'node:path'
import type * as Config from '#config'
import { atomicWrite, hash, readOptional, withLock } from '#lib/outbox/files.ts'
import { workstreamStoragePaths } from '#lib/workstreams/storagePaths.ts'
import type { AgentIdentity } from '#shared/config/types.ts'
import { loadAutomationDir, type AutomationFileEntry } from '#shared/models/Automation/loadAutomationDir.ts'
import { PlainDate } from '#universal/dates/nbdt/mod.ts'

type Paths = Pick<typeof Config, 'DIR_AUTOMATIONS' | 'DIR_STATE' | 'DIR_BASE'>
export const heartbeatCommand = 'agent:heartbeat'

function charter(today: string) {
  return `---
created: ${today}
updated: ${today}
kind: system
run: ${heartbeatCommand}
every: 5m
status: active
---

Look for timely work within my role.

Review my commitments, open to-dos, reminders, projects, responsibilities in About Me and material shared with me.
Notice upcoming commitments, changed facts and opportunities that need attention.
Suggest a next step when the owner wants to decide first. Otherwise make useful progress within my authority.
Leave existing assignments to Projects. Stay quiet when there is nothing useful to do.
`
}

const containsHeartbeat = ({ automation }: AutomationFileEntry) =>
  automation.commands.some(({ run }) => run === heartbeatCommand)

export interface Heartbeat {
  name: string
  brief: string
  /** Explicit clock times each call for a duty review. Intervals only poll for changes. */
  timeZone?: string
  status: 'active' | 'paused' | 'expired'
  revision: string
}

/** A renamed or grouped charter keeps its own instructions, schedule and pause switch. */
export async function readHeartbeat(config: Paths, name?: string): Promise<Heartbeat | undefined> {
  const { byName } = await loadAutomationDir(config.DIR_AUTOMATIONS, [workstreamStoragePaths(config).automationsDir])
  const entry = name ? byName.get(name) : [...byName.values()].find(containsHeartbeat)
  if (!entry || !containsHeartbeat(entry)) return
  const { automation } = entry
  return {
    name: automation.name,
    brief: automation.brief,
    timeZone: automation.trigger.kind === 'at' ? (automation.trigger.zone ?? 'local') : undefined,
    status: automation.isRunnable(PlainDate.today()) ? 'active' : automation.status === 'paused' ? 'paused' : 'expired',
    revision: hash(JSON.stringify(automation)),
  }
}

// Provisioning can supply the agent identity after the service starts. Install once and leave
// the notebook file to its owner, even if they subsequently remove it or change its command.
export function agentHeartbeatSetup(config: Paths, identity: () => AgentIdentity | undefined) {
  let ready = false
  return async () => {
    if (ready || !identity()) return
    const { automationsDir, stateDir } = workstreamStoragePaths(config)
    const marker = path.join(config.DIR_STATE, 'agent', 'heartbeat-installed')
    // Share the Automations editor's lock so a concurrent creation never replaces either file.
    await withLock(path.join(stateDir, 'storage.lock'), async () => {
      if (await readOptional(marker)) return
      const { byName, errors } = await loadAutomationDir(config.DIR_AUTOMATIONS, [automationsDir])
      const today = PlainDate.today().ymd
      if (![...byName.values()].some(containsHeartbeat)) {
        const name = byName.has('heartbeat') ? 'agent-heartbeat' : 'heartbeat'
        if (byName.has(name) || errors.some((error) => path.basename(error.path, '.md') === name))
          throw new Error('Review the conflicting Heartbeat file in Automations before starting agent checks.')
        await mkdir(config.DIR_AUTOMATIONS, { recursive: true })
        await writeFile(path.join(config.DIR_AUTOMATIONS, name + '.md'), charter(today), { flag: 'wx', mode: 0o600 })
      }
      await atomicWrite(marker, today)
    })
    ready = true
  }
}
