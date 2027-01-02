import { fileURLToPath } from 'node:url'
import { agentIdentity, readSkyConfigFile } from '#shared/config/loader.ts'
import { readPromptFile } from '#shared/prompts/load.ts'
import { renderPromptFile } from '#shared/prompts/mod.ts'
import { soulForTurn, type SoulScope } from './soul.ts'

const file = fileURLToPath(new URL('./prompts/autonomy.prompt.md', import.meta.url))

/** The reusable part of the prompt may be persisted. Inherited preferences stay out of it. */
export async function withAgentOperations(instructions: string, configFile?: string): Promise<string> {
  if (!agentIdentity(readSkyConfigFile(configFile)?.parsed.agent)) return instructions
  const { output } = renderPromptFile(await readPromptFile(file), file)
  return [output, instructions].filter(Boolean).join('\n\n')
}

/** Each task still owns its tools, permissions and narrower instructions. */
export async function withAgentAutonomy(instructions: string, scope?: SoulScope): Promise<string> {
  const parts = await Promise.all([soulForTurn({ scope }), withAgentOperations(instructions)])
  return parts.filter(Boolean).join('\n\n')
}
