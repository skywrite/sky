import { join } from 'node:path'
import type { TerminalHarness } from '#lib/agents/terminal/mod.ts'
import type { CodingHarness } from './desktop.ts'

interface Capabilities {
  reviewArgs: string[]
  delegate?: TerminalHarness
}

// Each harness chooses its own interactive review mode. Only Pi also has a managed
// guest adapter with Sky's inference transport, tool policy and structured results.
const adapters: Record<CodingHarness, Capabilities> = {
  codex: { reviewArgs: ['--sandbox', 'read-only'] },
  claude: { reviewArgs: ['--permission-mode', 'plan'] },
  pi: {
    reviewArgs: ['--no-extensions', '--no-skills', '--no-prompt-templates', '--tools', 'read,grep,find,ls'],
    delegate: async (...args) => (await import('#lib/agents/terminal/pi.ts')).runPi(...args),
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
