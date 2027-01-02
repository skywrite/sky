import {
  formatGroupsBlock,
  formatPeopleBlock,
  gatherGroupEntities,
  gatherPeopleEntities,
} from '#commands/all/ai/context/_entityContext.ts'
import { withAgentOperations } from '#lib/agents/autonomyPrompt.ts'
import { LEGAL_REVIEW_CHAT_INSTRUCTIONS } from '#lib/legalReview/chat.ts'
import type { SecretsProvider } from '#lib/secrets/SecretsProvider.ts'
import { WRITING_VOICE_CHAT_INSTRUCTIONS } from '#lib/writingVoice/tools.ts'
/**
 * The base system prompt for a chat session, rendered once per session so
 * it stays byte-identical and prompt-cached: the interaction-ranked people
 * list for grounding, and the standing preference memories — read straight
 * from disk, not the service, so resumed sessions get them too and a
 * service outage costs context documents, never the standing preferences.
 * Every host renders it here, so two hosts cannot prompt the model
 * differently.
 */
import { agentIdentity, readSkyConfigFile } from '#shared/config/loader.ts'
import { loadMemories, renderPreferenceBlock } from '#shared/models/Memory/mod.ts'
import { readPromptFile } from '#shared/prompts/load.ts'
import { type RenderInput, renderPromptFile } from '#shared/prompts/mod.ts'
import { googleAccountsBlock } from './googleAccounts.ts'
import { profileContext } from './profileContext.ts'

const PROMPT_FILE = new URL('./prompts/chat.prompt.md', import.meta.url).pathname

const AGENT_VM_TOOLS_INSTRUCTIONS = [
  '## Guest VM tools',
  '',
  'You are operating inside your own virtual machine. Use the guest tools available to you:',
  '- **delegate_to_terminal_agent**: run shell commands, edit files, inspect local code or tests, and research public websites with `read_public_page` inside the VM.',
  '- **agent_broker**: access owner-granted external accounts, linked folders, and allowed host browser sites under broker policy and approvals.',
  '- **buy_item**: check purchasing limits, propose purchases for owner review, or buy within granted limits through Money.',
  '- **install_packages**: request portable tools through Flox or approved Ubuntu system dependencies.',
  '- Mac-only **computer_task** is unavailable inside the VM.',
].join('\n')

function stripNativeMacTasks(prompt: string): string {
  return prompt.replace(/(?:^|\n{2,})## Native Mac tasks\n[\s\S]*?(?=\n{2,}## |\s*$)/, '')
}

export interface ChatSystemPromptInput {
  /** Notebook config — the people stores read DIR_PEOPLE and DIR_PEOPLE_OLD, the Google accounts block DIR_ORGS */
  config: Record<string, unknown>
  clock: RenderInput['context']
  memoryDir: string
  /** The keychain the connected Google accounts are listed from; without it the prompt names none */
  secrets?: SecretsProvider
}

/**
 * Where the notebook lives. File tools resolve a bare path from home (web) or the shell's folder (CLI),
 * so a notebook path the user names must reach them in full, or the model hunts for a lookalike folder.
 */
export function notebookBlock(config: Record<string, unknown>): string {
  const dir = config.DIR_BASE
  if (typeof dir !== 'string' || !dir) return ''
  const home = config.DIR_HOME
  const short = typeof home === 'string' && dir.startsWith(`${home}/`) ? `~/${dir.slice(home.length + 1)}` : undefined
  return (
    `## Notebook folder\n\nMy notebook is the folder ${short ? `\`${short}\` (\`${dir}\`)` : `\`${dir}\``}. ` +
    'A notebook path I name, such as `people/...` or `projects/...`, means that path inside it: give file tools the full path. ' +
    'Another folder that looks like a notebook, such as an old copy or a backup, is not it.'
  )
}

export async function renderChatSystemPrompt(
  input: ChatSystemPromptInput,
): Promise<{ prompt: string; peopleCount: number }> {
  const [people, groups, memories, template, profile, google] = await Promise.all([
    gatherPeopleEntities(input.config),
    gatherGroupEntities(),
    loadMemories(input.memoryDir),
    readPromptFile(PROMPT_FILE),
    profileContext(input.config),
    input.secrets
      ? googleAccountsBlock({ secrets: input.secrets, orgsDir: input.config.DIR_ORGS as string | undefined })
      : '',
  ])
  const agent = agentIdentity(readSkyConfigFile()?.parsed.agent)
  const { output } = renderPromptFile(template, 'chat.prompt.md', {
    agent: agent && { name: agent.name, role: agent.role },
    context: input.clock,
    entities: { block: formatPeopleBlock(people), groups: formatGroupsBlock(groups) },
    memory: { block: renderPreferenceBlock(memories) },
    google: { block: google },
  })
  const baseOutput = agent ? stripNativeMacTasks(output) : output
  return {
    prompt: [
      await withAgentOperations(baseOutput),
      notebookBlock(input.config),
      profile,
      WRITING_VOICE_CHAT_INSTRUCTIONS,
      LEGAL_REVIEW_CHAT_INSTRUCTIONS,
      agent ? AGENT_VM_TOOLS_INSTRUCTIONS : '',
    ]
      .filter(Boolean)
      .join('\n\n'),
    peopleCount: people.length,
  }
}
