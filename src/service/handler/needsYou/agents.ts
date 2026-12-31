import { join } from 'node:path'
import { AssignmentReport, type AssignmentSummary } from '#lib/agents/assignments.ts'
import type { Report } from '#lib/agents/broker/protocol.ts'
import type { BrowserHandoff } from '#lib/agents/browserHandoff.ts'
import { describeChange } from '#lib/agents/folders/protocol.ts'
import type { AgentsHost } from '#lib/agents/host.ts'
import { pendingReviews, type Entry as SoftwareEntry } from '#lib/agents/software/policy.ts'
import type { AgentSummary } from '#lib/agents/types.ts'
import { changeDetails as datasetDetails, mutationLabel } from '#lib/datasets/protocol.ts'
import { applicationLabel, recommendationLabel } from '#lib/involvement/application.ts'
import type { ReviewStage } from '#lib/involvement/discussion.ts'
import type { PendingRequest } from '#lib/involvement/protocol.ts'
import { atomicWrite, hash, readOptional } from '#lib/jobs/files.ts'
import type { ZonedDateTime } from '#universal/dates/nbdt/mod.ts'
import { agentRequest } from '../agents/bridge.ts'
import { liveHandoffs } from '../agents/browserHandoff.ts'
import { dueFields, pressing, sentence } from './rows.ts'
import type { Need, NeedsYouReport } from './types.ts'
import { requestTime, workCreated } from './when.ts'

export interface AgentWork {
  assignments: AssignmentReport | null
  pending: Report['pending']
  incomplete?: boolean
}

/** An agent runs in its own machine and can be slow to answer. The page never waits longer than this for one. */
const PATIENCE_MS = 2500

const reviewLabel: Record<ReviewStage, string> = {
  ...applicationLabel,
  final: 'Codex recommendation ready',
  blocked: 'Codex review needs attention',
  waiting: 'Codex is waiting for a reply',
  discussing: 'In review with Codex',
  paused: 'Codex discussion paused',
}

// Codex can be waiting for the agent's reply while the review continues without the owner.
function reviewState({ stage, reviewing }: PendingRequest): Need['requestState'] {
  switch (stage) {
    case 'approval':
    case 'blocked':
    case 'failed':
    case 'paused':
      return 'blocked'
    case 'waiting':
    case 'discussing':
    case 'applied':
      return 'continuing'
    case undefined:
      return reviewing ? 'continuing' : 'finished'
    default:
      return 'finished'
  }
}

// A guest may still be running a build that only publishes the question in Work.
// Fill a few missing summaries per pass. Never cache a draft or a mismatched revision.
async function readQuestions(
  host: AgentsHost,
  key: string,
  report: AssignmentReport,
  previous?: AssignmentReport | null,
  registration?: string,
) {
  const pending: AssignmentSummary[] = []
  const items = report.items.map((item) => {
    if (!item.hasOpenInvitation || item.openQuestion || !['working', 'queued', 'completed'].includes(item.status))
      return item
    const known = previous?.items.find((old) => old.id === item.id && old.revision === item.revision)?.openQuestion
    if (known) return { ...item, openQuestion: known }
    if (pending.length >= 4) return item
    const copy = { ...item }
    pending.push(copy)
    return copy
  })
  await Promise.all(
    pending.map(async (item) => {
      const detail = await agentRequest(host, key, undefined, item.id, undefined, registration).catch(() => null)
      const selected = detail?.selected
      if (selected?.id === item.id && selected.revision === item.revision)
        item.openQuestion = selected.preview?.question
    }),
  )
  return { ...report, items }
}

/** What a running agent is working on and stopped on. One that does not answer in time keeps what it said last. */
export function createAgentAsk(host: AgentsHost, dir?: string) {
  const file = (identity: string) => join(dir!, hash(identity) + '.json')
  // Store summaries only. Never reconstruct a draft or a capability from a stale read.
  async function restore(agent: AgentSummary, identity: string) {
    if (!dir || last.has(identity)) return
    const raw = await readOptional(file(identity)).catch(() => undefined)
    if (!raw) return
    try {
      const saved = AssignmentReport.parse(JSON.parse(raw))
      if (saved.agent === agent.key && !last.has(identity))
        last.set(identity, { assignments: saved, pending: [], incomplete: true })
    } catch {
      /* A successful poll replaces damaged or incompatible snapshots. */
    }
  }

  const last = new Map<string, AgentWork>()
  const asking = new Map<string, Promise<AgentWork>>()

  function ask(owner: AgentSummary, identity: string): Promise<AgentWork> {
    const { key, registration } = owner
    const active = asking.get(identity)
    if (active) return active
    const job = (async () => {
      const previous = last.get(identity)
      const [assignments, broker] = await Promise.all([
        agentRequest(host, key, undefined, undefined, undefined, registration).catch(() => null),
        host.broker?.profile(key).catch(() => null),
      ])
      const work = {
        assignments: assignments ?? previous?.assignments ?? null,
        pending: broker?.pending ?? previous?.pending ?? [],
        incomplete: !assignments || (!!host.broker && !broker),
      }
      // Even a slow detail request must leave the list and broker approvals available.
      last.set(identity, work)
      if (!assignments) return work
      const result = {
        ...work,
        assignments: await readQuestions(host, key, assignments, previous?.assignments, registration),
      }
      last.set(identity, result)
      if (
        dir &&
        (previous?.incomplete ||
          JSON.stringify(result.assignments.items) !== JSON.stringify(previous?.assignments?.items))
      ) {
        const { protocol, agent, items } = result.assignments
        await atomicWrite(file(identity), JSON.stringify({ protocol, agent, items }), { sync: true }).catch(() => {
          result.incomplete = true
        })
      }
      return result
    })().finally(() => asking.delete(identity))
    asking.set(identity, job)
    return job
  }

  return async (agent: AgentSummary): Promise<AgentWork | null> => {
    const identity = agent.key + ':' + agent.registration
    await restore(agent, identity)
    if (agent.status !== 'running' && agent.status !== 'degraded') {
      // The broker is local to the owner. Its permissions do not depend on a running VM.
      const cached = last.get(identity)
      const broker =
        host.broker &&
        (await Promise.race([
          host.broker.profile(agent.key).catch(() => null),
          new Promise<null>((resolve) => setTimeout(resolve, PATIENCE_MS, null)),
        ]))
      if (!cached && !broker) return null
      return { assignments: cached?.assignments ?? null, pending: broker?.pending ?? [], incomplete: true }
    }
    const work = await Promise.race([
      ask(agent, identity),
      new Promise<null>((resolve) => setTimeout(resolve, PATIENCE_MS, null)),
    ])
    if (work) return work
    const cached = last.get(identity)
    return cached ? { ...cached, incomplete: true } : null
  }
}
export type AgentAsk = ReturnType<typeof createAgentAsk>

/** What every agent needs the owner for. */
export function createAgentWork(host: AgentsHost, ask: AgentAsk = createAgentAsk(host)) {
  return async (
    now: ZonedDateTime,
    failed: NeedsYouReport['failed'],
    continuing?: Map<string, Set<string>>,
  ): Promise<Need[]> => {
    const { agents } = await host.list()
    const rows = await Promise.all(
      agents.map(async (agent) => {
        // Proposals have already crossed to the owner's Sky. Reading them never wakes a VM.
        let incomplete = host.involvement?.incomplete(agent)
        const requests = await host.involvement?.pending(agent).catch(() => {
          incomplete = true
          return []
        })
        const [work, handoffs, software] = await Promise.all([
          ask(agent),
          liveHandoffs(agent),
          host.software
            ? Promise.race([
                host.software.profile(agent.key).catch(() => null),
                new Promise<null>((resolve) => setTimeout(resolve, PATIENCE_MS, null)),
              ])
            : null,
        ])
        const running = agent.status === 'running' || agent.status === 'degraded'
        if (incomplete || (running && (!work || work.incomplete || (host.software && !software))))
          failed.push({
            source: agent.name,
            says: `Sky couldn’t check all requests from ${agent.name}. It will retry when connected.`,
            href: `/agents/${agent.key}`,
          })
        const softwareReviews = software ? pendingReviews(software.history) : []
        const actions = continuingActions(work)
        continuing?.set(agent.key, actions)
        return agentRows(agent, work, now, requests, softwareReviews, actions, handoffs)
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

/** The complete question or recovery instructions stay on the assignment. */
function excerpt(value: string) {
  const text = value.replace(/\s+/g, ' ').trim()
  const chars = Array.from(text)
  if (chars.length <= 240) return text
  const start = chars.slice(0, 239).join('')
  return start.replace(/\s+\S{0,30}$/, '') + '…'
}

function continuingActions(work: AgentWork | null) {
  return new Set(
    work?.assignments?.items.flatMap((item) =>
      (item.status === 'working' || item.status === 'queued') && !item.waitingForAction
        ? (item.continuingActions ?? [])
        : [],
    ),
  )
}

export function agentRows(
  agent: AgentSummary,
  work: AgentWork | null,
  now: ZonedDateTime,
  requests: PendingRequest[] = [],
  softwareReviews: SoftwareEntry[] = [],
  continuing = continuingActions(work),
  handoffs: BrowserHandoff[] = [],
): Need[] {
  const { key, name, registration } = agent
  const line = (template: string) =>
    sentence(template, { fill: { agent: name }, linkOf: (each) => (each === name ? `/agents/${key}` : null) })
  const own = { via: 'agents', agent: key, name, registration }
  const ask = (title: string, question?: string) => {
    const words = excerpt(question ?? '')
    if (!words) return { line: line(STATUS.waiting.says(title)) }
    return {
      line: sentence('{agent} asks about “{title}”. {question}', {
        fill: { agent: name, title, question: words },
        linkOf: (each) => (each === name ? '/agents/' + key : null),
      }),
      prompt: { context: title, text: words },
    }
  }
  const rows: Need[] = []
  for (const handoff of handoffs) {
    rows.push({
      ...own,
      id: 'browser:' + key + ':' + handoff.id,
      version: handoff.id,
      kind: 'direction',
      type: 'browser',
      time: requestTime('Requested', handoff.at, now),
      requestState: 'blocked',
      urgent: true,
      line: line('{agent} needs you to verify on ' + (handoff.field?.origin ?? handoff.origin) + '.'),
      handoff,
    })
  }
  for (const request of requests) {
    const label =
      request.stage === 'final' && request.recommendation
        ? recommendationLabel[request.recommendation]
        : request.stage
          ? reviewLabel[request.stage]
          : 'Code review for ' + request.projectName
    rows.push({
      ...own,
      kind: 'review',
      type: request.kind,
      time: requestTime('Received', request.receivedAt, now),
      requestCategory: 'improvement',
      requestState: reviewState(request),
      projectName: request.projectName,
      prompt: { context: label, text: request.title },
      stage: request.stage,
      urgent: false,
      reviewing: request.reviewing,
      id: `request:${key}:${registration}:${request.version}`,
      proposal: request.version,
      version: request.outcome ?? request.version,
      line: sentence('{agent} wants your review of “{title}” for {project}', {
        fill: { agent: name, title: request.title, project: request.projectName },
        linkOf: (each) => (each === name ? `/agents/${key}` : null),
      }),
    })
  }
  for (const { id, request, sender, folderScope, datasetBefore, at } of work?.pending ?? []) {
    const shared = {
      ...own,
      time: requestTime('Requested', at, now),
      requestCategory: 'approval' as const,
      requestState: continuing.has(id) ? ('continuing' as const) : ('blocked' as const),
      id: `send:${key}:${id}`,
      version: id,
      kind: 'review' as const,
      urgent: false,
    }
    if (request.op === 'dataset') {
      const label = mutationLabel[request.request.op]
      rows.push({
        ...shared,
        type: 'send',
        verb: 'dataset',
        request: id,
        from: name,
        to: sender,
        subject: label,
        text: datasetDetails(request.request, datasetBefore),
        line: sentence('{agent} wants to {change} in “{dataset}”.', {
          fill: { agent: name, change: label.toLowerCase(), dataset: sender },
          linkOf: (each) => (each === name ? '/agents/' + key : null),
        }),
      })
      continue
    }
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
            request: id,
            from: name,
            to: request.destination,
            text: request.fields.map((field) => `${field.name}: ${field.value}`).join('\n'),
          },
    )
  }
  const assignments = work?.assignments?.items ?? []
  for (const item of assignments) {
    const { id, revision, status, title, due, awaitingGoAhead, hasOpenInvitation, hasView } = item
    const time =
      requestTime(
        status === 'review' ? 'Ready for review' : status === 'failed' ? 'Failed' : 'Requested',
        item.requestAtUTC,
        now,
      ) ?? workCreated(id)
    const requestApp =
      !awaitingGoAhead &&
      !item.investigation &&
      status !== 'failed' &&
      status !== 'review' &&
      !agent.maintenance?.some((m) => m.workId === id) &&
      (item.requestCategory === 'decision' || item.requestCategory === 'question') &&
      item.apps?.some((app) => app.slug === item.requestApp?.slug)
        ? item.requestApp
        : undefined
    const href = `/agents/${key}/work/${encodeURIComponent(id)}`
    const limit =
      item.scheduleNote || item.dailyLimit
        ? { id, scheduleNote: item.scheduleNote, dailyLimit: item.dailyLimit, feedbackStatus: item.feedbackStatus }
        : undefined
    // A failed diagnostic has no decision for the owner. Keep explicit repair questions and approvals.
    if (item.investigation && status === 'failed') continue
    if (status === 'review' || status === 'waiting' || (status === 'failed' && !hasOpenInvitation)) {
      const waitingApproach = status === 'waiting' && Boolean(awaitingGoAhead)
      const failure = status === 'failed' && excerpt(item.summary)
      rows.push({
        ...own,
        time,
        id: `assignment:${key}:${id}`,
        requestState: status === 'review' ? 'finished' : 'blocked',
        requestCategory:
          status === 'failed' || item.requestCategory === 'problem' || agent.maintenance?.some((m) => m.workId === id)
            ? 'problem'
            : waitingApproach || status === 'review'
              ? 'approval'
              : (item.requestCategory ?? 'question'),
        version: waitingApproach ? `${revision}:approach` : revision,
        kind: waitingApproach ? 'review' : STATUS[status].kind,
        ...(status === 'waiting' && !waitingApproach
          ? ask(title, item.summary)
          : {
              line: line(
                waitingApproach ? `{agent} wants to confirm the approach for “${title}”.` : STATUS[status].says(title),
              ),
              ...(failure && { prompt: { context: `Couldn’t finish “${title}”`, text: failure } }),
            }),
        ...dueFields(due, now),
        urgent: pressing(due, now),
        type: 'assignment',
        ...(item.apps && { apps: item.apps }),
        ...(requestApp && { requestApp }),
        work: id,
        status,
        ...(hasView && !waitingApproach && { hasView: true }),
        href,
      })
    } else if (
      hasOpenInvitation &&
      (status === 'working' ||
        status === 'queued' ||
        status === 'completed' ||
        status === 'withdrawn' ||
        status === 'failed')
    ) {
      rows.push({
        ...own,
        time,
        id: `invitation:${key}:${id}`,
        version: item.invitationRevision ?? revision,
        kind: 'direction',
        ...ask(title, item.openQuestion),
        requestCategory: item.requestCategory ?? 'question',
        requestState: limit || status === 'failed' ? 'blocked' : status === 'completed' ? 'finished' : 'continuing',
        ...(limit && { limit }),
        ...dueFields(due, now),
        urgent: pressing(due, now),
        href,
        ...(hasView || requestApp
          ? {
              type: 'assignment' as const,
              ...(item.apps && { apps: item.apps }),
              ...(requestApp && { requestApp }),
              work: id,
              status: 'invitation' as const,
              ...(hasView && { hasView: true }),
            }
          : { type: 'page' as const, action: 'Answer' }),
      })
    } else if (limit && status === 'queued') {
      rows.push({
        ...own,
        time,
        id: `limit:${key}:${id}`,
        version: item.dailyLimit?.revision ?? revision,
        kind: 'direction',
        requestState: 'blocked',
        requestCategory: 'problem',
        line: line(`{agent} paused work on “${title}”.`),
        ...dueFields(due, now),
        urgent: pressing(due, now),
        type: 'page',
        href,
        limit,
      })
    }
  }
  for (const item of softwareReviews) {
    const what =
      item.kind === 'install'
        ? item.packages.length
          ? `install ${item.packages.slice(0, 3).join(', ')}${item.packages.length > 3 ? ` and ${item.packages.length - 3} more` : ''}`
          : 'install Ubuntu packages'
        : item.kind === 'weekly'
          ? 'install system updates'
          : 'install security updates'
    rows.push({
      ...own,
      time: requestTime('Requested', item.at, now),
      id: `software:${key}:${item.id}`,
      version: item.id,
      requestCategory: 'approval',
      requestState: 'blocked',
      kind: 'review',
      action: 'Review',
      line: line(`{agent} needs your approval to ${what}.`),
      urgent: false,
      type: 'page',
      href: `/agents/${key}/settings/software`,
    })
  }
  for (const update of agent.maintenance ?? []) {
    if (update.state !== 'decision' && update.state !== 'blocked') continue
    // A maintenance alert can be the host's copy of the very same assignment.
    const linked = update.workId && assignments.find((item) => item.id === update.workId)
    if (
      linked &&
      (['waiting', 'review', 'withdrawn'].includes(linked.status) ||
        (linked.status === 'failed' && !linked.investigation) ||
        (update.state === 'decision' && linked.status !== 'paused'))
    )
      continue
    rows.push({
      ...own,
      time: requestTime('Reported', update.at, now),
      id: `update:${key}:${update.id}`,
      version: update.state === 'decision' ? update.id : `${update.id}:blocked`,
      kind: 'direction',
      requestState: 'blocked',
      requestCategory: 'problem',
      ...(update.message && { prompt: { context: 'Maintenance', text: excerpt(update.message) } }),
      action: update.state === 'decision' ? 'Answer' : 'Review',
      line: line(
        update.state === 'decision'
          ? '{agent} needs your answer to finish its update.'
          : '{agent} needs your attention on a blocked maintenance issue.',
      ),
      urgent: false,
      type: 'page',
      href: update.workId
        ? `/agents/${key}/work/${encodeURIComponent(update.workId)}`
        : `/agents/${key}/settings/software`,
    })
  }
  return rows
}
