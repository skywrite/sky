import { readFile, writeFile } from 'node:fs/promises'
import * as path from 'node:path'
import { agentIdentity, readSkyConfigFile } from '#shared/config/loader.ts'
import { skyLocalDir } from '#shared/config/roots.ts'
import { currentHeartbeatBrief } from './heartbeatBrief.ts'
import { migrateBuiltBrief, storedWorkPolicy } from './policyMigration.ts'

// Called only on the notebook updater's disposable copy. Leave the original YAML,
// schedule, pause state and any owner edits in place. Never seed a missing file.
export async function stageAgentBriefs(home: string, book: string, files: { name: string }[]) {
  const agent = readSkyConfigFile(path.join(skyLocalDir(home), 'config.jsonc'))?.parsed.agent
  const prepared: string[] = []
  if (!agentIdentity(agent)) return prepared
  for (const name of ['me/about.md', 'automations/heartbeat.md', 'automations/agent-heartbeat.md']) {
    if (!files.some((file) => file.name === name)) continue
    const file = path.join(book, name)
    const original = await readFile(file, 'utf8')
    let updated: string
    if (name === 'me/about.md') {
      const built = migrateBuiltBrief(original)
      // Keep review choices until the guest has saved them outside the profile.
      if (!built || (!built.generatedHold && !storedWorkPolicy.safeParse(agent?.workPolicy).success)) continue
      updated = built.text
    } else {
      const header = /^---\r?\n[\s\S]*?\r?\n---\r?\n/.exec(original)?.[0]
      if (!header || !/^run: agent:heartbeat\r?$/m.test(header)) continue
      const body = original.slice(header.length)
      const brief = currentHeartbeatBrief(body)
      if (brief === body) continue
      const newline = header.includes('\r\n') ? '\r\n' : '\n'
      updated = header + newline + brief.replaceAll('\n', newline) + newline
    }
    await writeFile(file, updated)
    prepared.push(name)
  }
  return prepared
}
