import { join } from 'node:path'
import type { TerminalHarness } from '#lib/agents/terminal/mod.ts'
import type { ModelProfile } from '#shared/ai/models.ts'
import type { CodingHarness } from './desktop.ts'

export interface MigrationTask {
  cwd: string
  prompt: string
  resultPath: string
  profile: ModelProfile
}

export type MigrationHarness = (task: MigrationTask, signal: AbortSignal) => Promise<void>

export const DEFAULT_MIGRATION_HARNESS: CodingHarness = 'pi'

interface Capabilities {
  reviewArgs: string[]
  delegate?: TerminalHarness
  migrate?: MigrationHarness
}

// Each harness chooses its own interactive review mode. Coding harnesses that run
// Sky tasks programmatically plug in through delegate and migrate.
const adapters: Record<CodingHarness, Capabilities> = {
  codex: { reviewArgs: ['--sandbox', 'read-only'] },
  claude: { reviewArgs: ['--permission-mode', 'plan'] },
  pi: {
    reviewArgs: ['--no-extensions', '--no-skills', '--no-prompt-templates', '--tools', 'read,grep,find,ls'],
    delegate: async (...args) => (await import('#lib/agents/terminal/pi.ts')).runPi(...args),
    migrate: async (...args) => (await import('#lib/agents/terminal/pi.ts')).runPiMigration(...args),
  },
}

export async function reviewCommand(
  name: CodingHarness,
  code: string,
  find: (command: string) => Promise<string | undefined>,
) {
  const path = (await find(name)) ?? (name === 'pi' ? await find(join(code, 'src/node_modules/.bin/pi')) : undefined)
  if (path) return [path, ...adapters[name].reviewArgs]
}

export function delegation(name: CodingHarness) {
  return adapters[name].delegate
}

export function migrationHarness(name: CodingHarness = DEFAULT_MIGRATION_HARNESS) {
  return adapters[name].migrate
}
