import { createAboutMeHost } from '#service/handler/settings/createAboutMeHost.ts'
import { readSkyConfigFile } from '#shared/config/loader.ts'
import type { AgentIdentity } from '#shared/config/types.ts'
import { setConfigValues } from '#shared/config/write.ts'
import { storedWorkPolicy } from './policyMigration.ts'

/** Runs as the guest user. Profile edits share About Me's lock and revision check.
 * Only change the fields still matching the identity seeded at setup. */
export async function installIdentity(
  next: AgentIdentity,
  configPath?: string,
  about?: ReturnType<typeof createAboutMeHost>,
) {
  const current = readSkyConfigFile(configPath)?.parsed.agent
  if (current && (next.name !== current.name || next.role !== current.role)) {
    const profile = about ?? createAboutMeHost(await import('#config'))
    const saved = await profile.read()
    const oldRole = '## Role\n\n' + current.name + ' · ' + current.role + '\n'
    const name = saved.name === current.name ? next.name : saved.name
    const text = saved.text.replace(oldRole, () => '## Role\n\n' + next.name + ' · ' + next.role + '\n')
    if (text !== saved.text || name !== saved.name) await profile.save({ ...saved, name, text })
  }
  const edits: { path: string[]; value: unknown }[] = []
  // Seed the assignment once. Later guest edits and resets survive every restart.
  if (next.harness && next.harness !== current?.harness) edits.push({ path: ['agent', 'harness'], value: next.harness })
  if (next.codexModel && current?.codexModel !== next.codexModel) {
    edits.push({ path: ['ai', 'taskAssignments', 'agent-codex'], value: { kind: 'preset', value: next.codexModel } })
    edits.push({ path: ['agent', 'codexModel'], value: next.codexModel })
  }
  if (next.codingModel && current?.codingModel !== next.codingModel) {
    edits.push({ path: ['ai', 'taskAssignments', 'agent-coding'], value: { kind: 'preset', value: next.codingModel } })
    if (next.useForReasoning) edits.push({ path: ['ai', 'roles', 'reasoning'], value: next.codingModel })
  }
  // An older host may send only a name and role on restart. Preserve guest migrations.
  const policy = next.workPolicy ?? current?.workPolicy
  if (policy) {
    const value = storedWorkPolicy.parse(policy)
    if (JSON.stringify(current?.workPolicy) !== JSON.stringify(value))
      edits.push({ path: ['agent', 'workPolicy'], value })
  }
  for (const key of ['name', 'role', 'folder', 'work', 'codingModel', 'hidePortrait'] as const)
    if (JSON.stringify(current?.[key]) !== JSON.stringify(next[key]))
      edits.push({ path: ['agent', key], value: next[key] })
  if (edits.length) setConfigValues(edits, configPath)
}
