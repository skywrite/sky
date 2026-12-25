import type { AssignmentReport } from '#lib/agents/assignments.ts'
import type { AgentsHost } from '#lib/agents/host.ts'
import type { AgentSummary } from '#lib/agents/types.ts'
import type { ZonedDateTime } from '#universal/dates/nbdt/mod.ts'
import type { AgentAsk } from '../needsYou/agents.ts'
import { sentence } from '../needsYou/rows.ts'
import { sayDue } from '../needsYou/when.ts'
import type { WaitingRow } from './types.ts'

const SAYS: Partial<Record<AssignmentReport['items'][number]['status'], string>> = {
  queued: '{agent} will start on “{title}” next.',
  working: '{agent} is working on “{title}”.',
  paused: '{agent} paused “{title}”.',
}

/** What an agent has in hand. Work that waits for the owner is on Needs You, and only there. */
export function agentRows({ key, name }: AgentSummary, report: AssignmentReport | null, now: ZonedDateTime) {
  return (report?.items ?? []).flatMap(({ id, revision, status, title, due }): WaitingRow[] => {
    const says = SAYS[status]
    if (!says) return []
    const when = due ? sayDue(due, now) : null
    const late = when?.tone === 'late'
    return [
      {
        id: `assignment:${key}:${id}`,
        version: revision,
        group: late ? 'off' : 'track',
        who: name,
        what: title,
        line: sentence(says, {
          fill: { agent: name, title },
          linkOf: (each) => (each === name ? `/agents/${key}` : null),
        }),
        via: 'agents',
        when: { text: when?.text ?? '', ...(late ? { tone: 'late' } : {}) },
        note: '',
        facts: [],
        href: `/agents/${key}/work/${encodeURIComponent(id)}`,
      },
    ]
  })
}

export async function agentWork(host: AgentsHost, ask: AgentAsk, now: ZonedDateTime): Promise<WaitingRow[]> {
  const { agents } = await host.list()
  const rows = await Promise.all(
    agents.map(async (agent) => agentRows(agent, (await ask(agent))?.assignments ?? null, now)),
  )
  return rows.flat()
}
