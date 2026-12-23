import { fileURLToPath } from 'node:url'
import { agentIdentity, readSkyConfigFile } from '#shared/config/loader.ts'
import { readPromptFile } from '#shared/prompts/load.ts'
import { renderPromptFile } from '#shared/prompts/mod.ts'

const file = fileURLToPath(new URL('./prompts/autonomy.prompt.md', import.meta.url))

/** Agent mode supplies standing guidance. Each task still owns its tools, permissions and narrower instructions. */
export async function withAgentAutonomy(instructions: string): Promise<string> {
  if (!agentIdentity(readSkyConfigFile()?.parsed.agent)) return instructions
  const { output } = renderPromptFile(await readPromptFile(file), file)
  return [output, instructions].filter(Boolean).join('\n\n')
}
