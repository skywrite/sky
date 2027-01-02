import { existsSync } from 'node:fs'
import process from 'node:process'
import { DIR_BASE, DIR_SKY_LOCAL, DIR_USER_DATA } from '#config'
import { agentIdentity, readSkyConfigFile } from '#shared/config/loader.ts'
import { storedWorkPolicy } from './policyMigration.ts'
import { budgetDefaults, plans, workLimits } from './resources.ts'
import { defaultWorkPolicy } from './workPolicy.ts'

export function workPolicy(configFile?: string) {
  const raw = readSkyConfigFile(configFile)?.parsed.agent?.workPolicy
  return raw === undefined ? defaultWorkPolicy : storedWorkPolicy.parse(raw)
}

export function assignmentLimits(configFile?: string) {
  const saved = workLimits.safeParse(readSkyConfigFile(configFile)?.parsed.agent?.work)
  return { ...budgetDefaults, ...(saved.success ? saved.data : plans.Standard.work) }
}

/** Choose the VM transport even while the guest identity is being provisioned or upgraded. */
export function managedGuestInstallation(): boolean {
  const uid = process.getuid?.()
  return (
    process.platform === 'linux' &&
    Boolean(uid) &&
    process.geteuid?.() === uid &&
    DIR_SKY_LOCAL === '/home/sky/.sky' &&
    DIR_BASE === '/home/sky/Sky' &&
    DIR_USER_DATA === '/home/sky/Sky-Data' &&
    existsSync('/usr/local/bin/sky-boot') &&
    existsSync('/etc/sky-agent.conf')
  )
}

// A headless installation or an agent name alone must never authorize guest-only operations.
export function managedGuest(): boolean {
  return managedGuestInstallation() && Boolean(agentIdentity(readSkyConfigFile()?.parsed.agent))
}
