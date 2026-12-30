import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { TerminalHarness } from '#lib/agents/terminal/mod.ts'
import type { ReviewTool } from '#lib/involvement/discussion.ts'
import type { ModelProfile } from '#shared/ai/models.ts'
import type { CodingHarness, Handoff } from './desktop.ts'

export interface MigrationTask {
  cwd: string
  prompt: string
  resultPath: string
  profile: ModelProfile
}

export type MigrationHarness = (task: MigrationTask, signal: AbortSignal) => Promise<void>

export const DEFAULT_MIGRATION_HARNESS = 'pi'

interface Capabilities {
  reviewArgs: string[]
  delegate?: TerminalHarness
  migrate?: MigrationHarness
}

// Each harness chooses its own interactive review mode. Coding harnesses that run
// Sky tasks programmatically plug in through delegate and migrate.
const adapters: Record<CodingHarness, Capabilities> = {
  codex: {
    reviewArgs: ['--sandbox', 'read-only'],
    delegate: async (...args) => (await import('#lib/agents/terminal/codex.ts')).runCodex(...args),
    migrate: async (...args) => (await import('#lib/agents/terminal/codex.ts')).runCodexMigration(...args),
  },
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

/** This override belongs to just the interactive process started by the owner.
 * Neither the evidence nor anything supplied by the guest becomes an argument. */
export function discussionArgs(link: NonNullable<Handoff['discussion']>, codex: string) {
  const file = fileURLToPath(new URL('./reviewMcp.ts', import.meta.url))
  const args = ['--no-env-file', file, link.agent, link.registration, link.version, link.launch, codex]
  // Opening a review lets Codex ask the owner. Only the answer to a separate
  // MCP elicitation can authorize the write. Keep the shell read-only.
  const allowed = [
    'read_proposal',
    'discuss_with_agent',
    'wait_for_agent',
    'propose_final_fixes',
    'request_approval',
  ] satisfies ReviewTool[]
  const server = [
    'command=' + JSON.stringify(process.execPath),
    'args=' + JSON.stringify(args),
    'required=true',
    'tool_timeout_sec=600',
    'enabled_tools=' + JSON.stringify(allowed),
    'tools={' + allowed.map((name) => name + '={approval_mode="approve"}').join(', ') + '}',
  ].join(', ')
  return ['-c', 'mcp_servers.sky_review={' + server + '}', '-c', 'approvals_reviewer="user"']
}

export function delegation(name: CodingHarness) {
  return adapters[name].delegate
}

export function migrationHarness(name: CodingHarness = DEFAULT_MIGRATION_HARNESS) {
  return adapters[name].migrate
}
