import { readTextFile } from '#shared/fs/mod.ts'
import { AboutMeDocument } from './mod.ts'

/** The owner as me/about.md names them: the same identity summary:day uses. Empty until it says who they are. */
export async function loadOwnerNames(aboutMePath: string | undefined): Promise<string[]> {
  if (!aboutMePath) return []
  try {
    const me = AboutMeDocument.fromMarkdown(await readTextFile(aboutMePath))
    return [me.fullName, me.firstName]
  } catch {
    return []
  }
}
