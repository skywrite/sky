import * as path from 'node:path'
import { tool } from 'ai'
import { z } from 'zod'
import { PORT_SERVER } from '#shared/config.ts'
import stripHtmlComments from '#shared/models/Markdown/Document/_stripHtmlComments.ts'

const PAGE_SIZE = 50
const NOTES_LENGTH = 6000

interface GroupResult {
  name: string
  org: string | null
  path: string | null
  markdown: string | null
  conflict: boolean
  memberCount: number
  connections?: { from: string; to: string; type: string; label: string | null }[]
  canvasRefs?: string[]
  members: {
    name: string
    names: string[]
    title: string | null
    org: string | null
    orgs: { current: string[] }
    path: string
  }[]
}

export async function lookupGroup(
  notebookDir: string,
  { name, offset = 0 }: { name: string; offset?: number },
  request: (url: string, init: RequestInit) => Promise<Response> = fetch,
) {
  // A live lookup bypasses both the recent-contact ranking and document admission limits.
  const query = `query GroupLookup($name: String!, $offset: Int!) {
    groups(where: {name: $name}) {
      name org memberCount conflict path markdown
      connections(offset: $offset, limit: ${PAGE_SIZE + 1}) { from type to label }
      canvasRefs(offset: $offset, limit: ${PAGE_SIZE + 1})
      members(offset: $offset, limit: ${PAGE_SIZE}) { name names title org orgs {current} path }
    }
  }`
  try {
    const response = await request(`http://localhost:${PORT_SERVER}/graphql`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ query, variables: { name, offset } }),
    })
    if (!response.ok) throw new Error('Group directory unavailable')
    const { data, errors } = (await response.json()) as { data?: { groups: GroupResult[] }; errors?: unknown[] }
    if (!data || errors?.length) throw new Error('Could not read the group directory')
    const group = data.groups[0]
    if (!group) return { success: false as const, error: `No group named “${name}” was found. Check its full name.` }
    const next = offset + group.members.length
    const notes = stripHtmlComments(group.markdown ?? '').trim()
    const connections = group.connections ?? []
    const refs = group.canvasRefs ?? []
    return {
      success: true as const,
      name: group.name,
      org: group.org,
      memberCount: group.memberCount,
      connections: connections.slice(0, PAGE_SIZE),
      canvasRefs: refs.slice(0, PAGE_SIZE),
      ...(group.conflict ? { warning: 'Multiple group files share this name. Only membership is available.' } : {}),
      ...(group.path ? { path: path.relative(notebookDir, group.path) } : {}),
      ...(offset === 0 && notes
        ? { notes: notes.slice(0, NOTES_LENGTH), notesTruncated: notes.length > NOTES_LENGTH }
        : {}),
      members: group.members.map((person) => ({
        name: person.name,
        aliases: person.names.slice(1),
        title: person.title,
        org: person.org || person.orgs.current[0],
        path: path.relative(notebookDir, person.path),
      })),
      ...(next < group.memberCount || connections.length > PAGE_SIZE || refs.length > PAGE_SIZE
        ? { nextOffset: offset + PAGE_SIZE }
        : {}),
    }
  } catch {
    return {
      success: false as const,
      error: `Could not check membership of “${name}”. The notebook service is unavailable.`,
    }
  }
}

export function createGroupLookupTool(notebookDir: string) {
  return {
    group_lookup: tool({
      description:
        'Read group notes, members and canvas references by exact group name. Only members are on the roster. Connections use names or links and optional labels. Hierarchy goes from parent to child. Follow nextOffset for remaining members and connections. Use the source paths for profile details and ai_research for activity.',
      inputSchema: z.object({ name: z.string().trim().min(1), offset: z.number().int().min(0).optional() }),
      execute: (input) => lookupGroup(notebookDir, input),
    }),
  }
}
