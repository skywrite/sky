import * as path from 'node:path'
import { managedGuest } from '#lib/agents/managedGuest.ts'
import { DIR_AI, DIR_CODE_SRC } from '#shared/config.ts'
import { agentIdentity, readSkyConfigFile } from '#shared/config/loader.ts'
import { readTextFile } from '#shared/fs/mod.ts'
import { PromptCatalog } from './catalog.ts'

/** Guest notebooks are writable by the agent; ignore notebook prompt overrides in agent mode. */
export function promptOverridesDisabled(): boolean {
  return Boolean(agentIdentity(readSkyConfigFile()?.parsed.agent)) || managedGuest()
}

export function createPromptCatalog(roots?: { sourceDir?: string; overrideDir?: string }): PromptCatalog {
  return new PromptCatalog({
    sourceDir: roots?.sourceDir ?? DIR_CODE_SRC,
    overrideDir: promptOverridesDisabled() ? null : (roots?.overrideDir ?? path.join(DIR_AI, 'prompts')),
  })
}

/** Read a prompt afresh, applying notebook customizations and saved template references. */
export async function readPromptFile(file: string, overrideDir?: string): Promise<string> {
  const id = path.relative(DIR_CODE_SRC, file).split(path.sep).join('/')
  if (id.startsWith('../') || path.isAbsolute(id) || !id.endsWith('.prompt.md')) return readTextFile(file)
  return createPromptCatalog(overrideDir ? { overrideDir } : undefined).expand(id)
}
