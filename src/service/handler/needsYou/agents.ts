import type { AssignmentReport } from '#lib/agents/assignments.ts'
import type { Report } from '#lib/agents/broker/protocol.ts'
import { describeChange } from '#lib/agents/folders/protocol.ts'
import type { AgentsHost } from '#lib/agents/host.ts'
import type { AgentSummary } from '#lib/agents/types.ts'
import type { PendingRequest } from '#lib/involvement/protocol.ts'
import type { ZonedDateTime } from '#universal/dates/nbdt/mod.ts'
import { agentRequest } from '../agents/bridge.ts'
import { dueFields, pressing, sentence } from './rows.ts'
import type { Need, NeedsYouReport } from './types.ts'

export interface AgentWork {
  assignments: AssignmentReport | null
  pending: Report['pending']
}

/** An agent runs in its own machine and can be slow to answer. The page never waits longer than this for one. */
const PATIENCE_MS = 2500

/** What a running agent is working on and stopped on. One that does not answer in time keeps what it said last. */
export function createAgentAsk(host: AgentsHost) {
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

  return async (agent: AgentSummary): Promise<AgentWork | null> => {
    if (agent.status !== 'running' && agent.status !== 'degraded') return null
    const work = await Promise.race([
      ask(agent),
      new Promise<null>((resolve) => setTimeout(resolve, PATIENCE_MS, null)),
    ])
    return work ?? last.get(agent.key) ?? null
  }
}
export type AgentAsk = ReturnType<typeof createAgentAsk>

/** What every agent needs the owner for. */
export function createAgentWork(host: AgentsHost, ask: AgentAsk = createAgentAsk(host)) {
  return async (now: ZonedDateTime, failed: NeedsYouReport['failed']): Promise<Need[]> => {
    const { agents } = await host.list()
    const rows = await Promise.all(
      agents.map(async (agent) => {
        // Proposals have already crossed to the owner's Sky. Reading them never wakes a VM.
        let incomplete = host.involvement?.incomplete(agent)
        const requests = await host.involvement?.pending(agent).catch(() => {
          incomplete = true
          return []
        })
        if (incomplete)
          failed.push({
            source: agent.name,
            says: `Sky couldn’t check all requests from ${agent.name}. It will retry when connected.`,
            href: `/agents/${agent.key}`,
          })
        return agentRows(agent, await ask(agent), now, requests)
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

export function agentRows(
  agent: AgentSummary,
  work: AgentWork | null,
  now: ZonedDateTime,
  requests: PendingRequest[] = [],
): Need[] {
  const { key, name, registration } = agent
  const line = (template: string) =>
    sentence(template, { fill: { agent: name }, linkOf: (each) => (each === name ? `/agents/${key}` : null) })
  const own = { via: 'agents', agent: key, name }
  const rows: Need[] = []
  for (const request of requests) {
    rows.push({
      ...own,
      registration,
      kind: 'review',
      type: request.kind,
      projectName: request.projectName,
      urgent: false,
      reviewing: request.reviewing,
      id: `request:${key}:${registration}:${request.version}`,
      version: request.version,
      line: sentence('{agent} wants your review of “{title}” for {project}', {
        fill: { agent: name, title: request.title, project: request.projectName },
        linkOf: (each) => (each === name ? `/agents/${key}` : null),
      }),
    })
  }
  for (const { id, request, sender, folderScope } of work?.pending ?? []) {
    const shared = { ...own, id: `send:${key}:${id}`, version: id, kind: 'review' as const, urgent: false }
    if ('folder' in request) {
      const change = describeChange(request)
      const words =
        request.op === 'folder.request'
          ? '{agent} is asking for more access to “{folder}”.'
          : '{agent} wants to {change} in “{folder}”.'
      rows.push({
        ...shared,
        id: 'folder:' + key + ':' + id,
        type: 'folder',
        registration,
        request: id,
        folder: sender,
        change: request,
        folderScope,
        line: sentence(words, {
          fill: { agent: name, change: change[0].toLowerCase() + change.slice(1), folder: sender },
          linkOf: (each) => (each === name ? '/agents/' + key : null),
        }),
      })
      continue
    }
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
