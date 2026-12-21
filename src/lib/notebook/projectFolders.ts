import * as path from 'node:path'
import type ProjectDocument from '#shared/models/Project/mod.ts'
import openProjectNames from '#shared/nbfs/openProjectNames.ts'

const PROSE_LIMIT = 6000

/** Only a named overview resolves. A missing YAML status defaults to open even in an archive. */
export function projectIdentity(doc: ProjectDocument, folder: string) {
  if (doc.yamlError || typeof doc.name !== 'string' || !doc.name.trim()) return undefined
  const conflict = folder === 'open' && doc.yaml.status !== undefined && doc.yaml.status !== 'open'
  return { ref: 'projects/' + doc.name.trim(), projectStatus: conflict ? undefined : folder }
}

/** The prose under the first second-level heading that matches. */
function section(markdown: string, heading: RegExp): string {
  const lines = markdown.split('\n')
  const start = lines.findIndex((line) => /^##\s+/.test(line) && heading.test(line))
  if (start < 0) return ''
  const rest = lines.slice(start + 1)
  const end = rest.findIndex((line) => /^#{1,2}\s+/.test(line))
  return (end < 0 ? rest : rest.slice(0, end)).join('\n').trim().slice(0, PROSE_LIMIT)
}

export function projectScope(markdown: string) {
  return {
    intent:
      section(markdown, /what is the project/i) || section(markdown, /why (?:is this important|does this matter)/i),
    outcome: section(markdown, /\bdone\b/i),
  }
}

/**
 * Project folders in one status folder. The rule is the one project completion already follows
 * (service/handler/explorer/docs): a visible folder directly inside is a project, named by the folder, with or
 * without an overview. Closed projects are filed by year, so a year folder there holds projects.
 */
export async function projectFolders(statusDir: string, byYear: boolean): Promise<string[]> {
  const folders: string[] = []
  for (const name of (await openProjectNames(statusDir)).sort()) {
    const folder = path.join(statusDir, name)
    if (byYear && /^\d{4}$/.test(name))
      folders.push(...(await openProjectNames(folder)).sort().map((project) => path.join(folder, project)))
    else folders.push(folder)
  }
  return folders
}
