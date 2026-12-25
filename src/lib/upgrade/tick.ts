import process from 'node:process'
import { currentInstallation } from './current.ts'
import { migrateInstalled, tick } from './schedule.ts'

if (import.meta.main) {
  const install = currentInstallation()
  if (process.argv.includes('--migrate')) await migrateInstalled(install)
  else await tick(install)
}
