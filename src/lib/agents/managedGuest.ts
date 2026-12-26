import { existsSync } from 'node:fs'
import process from 'node:process'
import { DIR_BASE, DIR_SKY_LOCAL, DIR_USER_DATA } from '#config'
import { agentIdentity, readSkyConfigFile } from '#shared/config/loader.ts'
import { budgetDefaults, plans, workLimits } from './resources.ts'
import { legacyPolicy } from './types.ts'
import { WorkPolicy } from './workPolicy.ts'

export function configuredPolicy(configFile?: string) {
  const raw = readSkyConfigFile(configFile)?.parsed.agent?.workPolicy
  if (raw === undefined) return
  return WorkPolicy.parse(raw)
}

export function workPolicy(profile: string, configFile?: string) {
  return configuredPolicy(configFile) ?? legacyPolicy(profile)
}

export function assignmentLimits(autonomous = true, configFile?: string) {
  const saved = workLimits.safeParse(readSkyConfigFile(configFile)?.parsed.agent?.work)
  const defaults = autonomous ? budgetDefaults : { steps: 12, runsPerDay: 8, checksPerDay: 8, startsPerDay: 3 }
  return { ...defaults, ...(saved.success ? saved.data : plans.Standard.work) }
}

// A headless installation or an agent name alone must never authorize guest-only operations.
export function managedGuest(): boolean {
  const uid = process.getuid?.()
  return (
    process.platform === 'linux' &&
    Boolean(uid) &&
    process.geteuid?.() === uid &&
    DIR_SKY_LOCAL === '/home/sky/.sky' &&
    DIR_BASE === '/home/sky/Sky' &&
    DIR_USER_DATA === '/home/sky/Sky-Data' &&
    existsSync('/usr/local/bin/sky-boot') &&
    existsSync('/etc/sky-agent.conf') &&
    Boolean(agentIdentity(readSkyConfigFile()?.parsed.agent))
  )
}
