import type { AssignmentReport } from '#lib/agents/assignments.ts'
import type { Report } from '#lib/agents/broker/protocol.ts'
import type { AgentsHost } from '#lib/agents/host.ts'
import type { AgentSummary } from '#lib/agents/types.ts'
import type { ZonedDateTime } from '#universal/dates/nbdt/mod.ts'
import { agentRequest } from '../agents/bridge.ts'
import { dueFields, pressing, sentence } from './rows.ts'
import type { Need } from './types.ts'

interface AgentWork {
  assignments: AssignmentReport | null
  pending: Report['pending']
}

/** An agent runs in its own machine and can be slow to answer. The page never waits longer than this for one. */
const PATIENCE_MS = 2500

/** Asks every running agent what it is stopped on. One that does not answer keeps what it said last. */
export function createAgentWork(host: AgentsHost) {
  const last = new Map<string, AgentWork>()
  const asking = new Map<string, Promise<AgentWork>>()

  function ask({ key }: AgentSummary): Promise<AgentWork> {
    const active = asking.get(key)
    if (active) return active
    const job = (async () => {
      const [assignments, broker] = await Promise.all([
        agentRequest(host, key).catch(() => last.get(key)?.assignments ?? null),
        host.broker?.profile(key).catch(() => null),
      ])
      const work = { assignments, pending: broker?.pending ?? last.get(key)?.pending ?? [] }
      last.set(key, work)
      return work
    })().finally(() => asking.delete(key))
    asking.set(key, job)
    return job
  }

  return async (now: ZonedDateTime): Promise<Need[]> => {
    const { agents } = await host.list()
    const rows = await Promise.all(
      agents.map(async (agent) => {
        if (agent.status !== 'running' && agent.status !== 'degraded') return agentRows(agent, null, now)
        const work = await Promise.race([
          ask(agent),
          new Promise<null>((resolve) => setTimeout(resolve, PATIENCE_MS, null)),
        ])
        return agentRows(agent, work ?? last.get(agent.key) ?? null, now)
      }),
    )
    return rows.flat()
  }
}

const STATUS = {
  review: { kind: 'review', says: (title: string) => `{agent} finished “${title}”.` },
  waiting: { kind: 'direction', says: (title: string) => `{agent} has a question about “${title}”.` },
  failed: { kind: 'direction', says: (title: string) => `{agent} couldn’t finish “${title}”.` },
} as const

export function agentRows(agent: AgentSummary, work: AgentWork | null, now: ZonedDateTime): Need[] {
  const { key, name, registration } = agent
  const line = (template: string) =>
    sentence(template, { fill: { agent: name }, linkOf: (each) => (each === name ? `/agents/${key}` : null) })
  const own = { via: 'agents', agent: key, name }
  const rows: Need[] = []
  for (const { id, request, sender } of work?.pending ?? []) {
    const shared = { ...own, id: `send:${key}:${id}`, version: id, kind: 'review' as const, urgent: false }
    rows.push(
      request.op === 'send'
        ? {
            ...shared,
            line: line(`{agent} wants to send a message to ${request.target}.`),
            type: 'send',
            verb: 'send',
            registration,
            request: id,
            from: sender,
            to: request.target,
            ...(request.subject ? { subject: request.subject } : {}),
            text: request.text,
          }
        : {
            ...shared,
            line: line(`{agent} wants to send a form to ${new URL(request.destination).host}.`),
            type: 'send',
            verb: 'submit',
            registration,
            request: id,
            from: name,
            to: request.destination,
            text: request.fields.map((field) => `${field.name}: ${field.value}`).join('\n'),
          },
    )
  }
  for (const { id, revision, status, title, due } of work?.assignments?.items ?? []) {
    if (status !== 'review' && status !== 'waiting' && status !== 'failed') continue
    rows.push({
      ...own,
      id: `assignment:${key}:${id}`,
      version: revision,
      kind: STATUS[status].kind,
      line: line(STATUS[status].says(title)),
      ...dueFields(due, now),
      urgent: pressing(due, now),
      type: 'assignment',
      work: id,
      status,
      href: `/agents/${key}/work/${encodeURIComponent(id)}`,
    })
  }
  const update = agent.maintenance?.find(({ state }) => state === 'decision')
  if (update)
    rows.push({
      id: `update:${key}:${update.id}`,
      version: update.id,
      kind: 'direction',
      via: 'agents',
      line: line('{agent} needs your answer to finish its update.'),
      urgent: false,
      type: 'page',
      href: `/agents/${key}/settings/software`,
    })
  return rows
}
