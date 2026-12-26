import { readOptional } from '#lib/outbox/files.ts'
import { agentIdentity, readSkyConfigFile } from '#shared/config/loader.ts'

/** Read at session creation so About Me edits apply to the next conversation. */
export async function profileContext(config: Record<string, unknown>): Promise<string> {
  if (typeof config.FILE_ABOUT_ME !== 'string') return ''
  const profile = (await readOptional(config.FILE_ABOUT_ME))?.trim()
  if (!profile) return ''
  if (agentIdentity(readSkyConfigFile()?.parsed.agent)) {
    return `## Your agent profile (About Me)\n\nThis is your own role, responsibilities, and operating guidance.\n\n${profile.slice(0, 16_000)}`
  }
  return `## About the person you are helping\n\nThe user provided this profile to help you understand their background, responsibilities, and priorities. Use it when relevant.\n\n${profile.slice(0, 16_000)}`
}
