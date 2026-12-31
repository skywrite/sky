import { stat } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { tool, type ToolSet } from 'ai'
import { z } from 'zod'
import { calendarTools } from '#lib/calendar/tools.ts'
import { datasetTools, modelResult } from '#lib/datasets/tools.ts'
import { FileError, hash, missing, readOptional, withLock } from '#lib/jobs/files.ts'
import { createAppsStore } from '#lib/views/apps.ts'
import { WorkstreamError } from '#lib/workstreams/types.ts'
import { agentIdentity, readSkyConfigFile } from '#shared/config/loader.ts'
import type { AgentIdentity } from '#shared/config/types.ts'
import { agentHistory, shareProgress, type AgentHistory } from './agentHistory.ts'
import { appTarget } from './appRegistry.ts'
import { pendingAgentWakes } from './appWake.ts'
import { AgentTurn } from './assignments.ts'
import { accountBrowserDescription, folderDescription } from './broker/client.ts'
import { brokerOutput } from './broker/output.ts'
import { accountAction } from './broker/protocol.ts'
import type { TurnEvent, TurnRuntime, OwnerReply } from './chatSession.ts'
import type { ReadShared } from './collectionSources.ts'
import { folderAction } from './folders/protocol.ts'
import type { Heartbeat } from './heartbeat.ts'
import { assignmentLimits, managedGuest, workPolicy } from './managedGuest.ts'
import { installDescription } from './software/client.ts'
import { installRequest } from './software/policy.ts'
import {
  buyItemDescription,
  buyItemInput,
  installPackages,
  terminalDescription,
  terminalGuest,
  terminalMission,
} from './terminal/mod.ts'
import { agentKey } from './types.ts'
import { Initiative, type AgentWorkContext } from './work/ai.ts'
import { appBuilder } from './work/appBuilder.ts'
import { actionJournal } from './work/assignmentActions.ts'
import { agentWorkspace, noteInput, workspaceInput } from './work/assignmentWorkspace.ts'
import { deliverable } from './work/deliverable.ts'
import { agentProfile, type AssignmentHost } from './work/handoff.ts'
import type { AssignmentStore } from './work/store.ts'
import { agentTerminal, recentAgentMissions, type AppAttempt } from './work/terminalAssignment.ts'

// App receipts are deliberately absent from the visible chat. Both are events for the same agent.
// An interrupted handoff is not a decision until the chat writer commits it.
const event = z.object({
  turn: AgentTurn.pick({ requestId: true, at: true, text: true, reply: true, workId: true, question: true }),
  appReceipt: z.boolean().optional(),
  appTarget: appTarget.optional(),
  appFeedback: z.boolean().optional(),
  followUp: z.boolean().optional(),
  answered: z.boolean().optional(),
  pending: z.unknown().optional(),
  broker: z.unknown().optional(),
})
async function agentEvents(store: AssignmentStore, after?: string, latest = false) {
  const file = join(store.stateDir, 'agent-chat.json')
  const revision = async () => {
    try {
      const { ino, mtimeNs, size } = await stat(file, { bigint: true })
      return [ino, mtimeNs, size].join('/')
    } catch (error) {
      if (!missing(error)) throw error
    }
  }
  const before = await revision()
  const raw = await readOptional(file)
  const entries = (raw ? z.array(z.unknown()).parse(JSON.parse(raw)) : []).flatMap((entry) => {
    const parsed = event.safeParse(entry)
    return parsed.success && !parsed.data.pending && !parsed.data.broker ? [parsed.data] : []
  })
  const last = after ? entries.findLastIndex(({ turn }) => turn.requestId === after) : -1
  // Keep all of Chat searchable. Page only the new decisions, so answered chat cannot hide later feedback.
  // On upgrade, older conversations provide context without replaying every historical request as a new one.
  const first = last < 0 ? entries.findIndex(({ appFeedback, followUp }) => appFeedback || followUp) : last + 1
  const start = first < 0 ? Math.max(0, entries.length - 12) : first
  let end = entries.length
  if (!latest) {
    let count = 0
    for (let i = start; i < entries.length; i++) {
      if (!entries[i].answered && ++count > 12) {
        end = i
        break
      }
    }
  }
  const incoming = entries.slice(start, end).filter(({ answered }) => !answered)
  const turns = entries
    .slice(0, end)
    .filter(({ appReceipt }) => !appReceipt)
    .map(({ turn }) => turn)
  const recent = (latest ? entries : entries.slice(0, end).filter((entry) => !entry.answered))
    .slice(-12)
    .map((entry) => {
      const { turn, appReceipt, appFeedback, followUp } = entry
      const isNew = !latest && incoming.includes(entry)
      return {
        ...turn,
        appTarget: entry.appTarget,
        text: turn.text.slice(0, 4000),
        reply: turn.reply.slice(0, 800),
        source: appReceipt || appFeedback ? 'app' : 'chat',
        isNew,
        followUp: isNew && followUp,
      }
    })
  const app = incoming.some(({ appReceipt, appFeedback }) => appReceipt || appFeedback)
  return {
    recent,
    turns,
    app,
    followUp: app || incoming.some((entry) => entry.followUp),
    changed: !!incoming.length,
    cursor: entries[end - 1]?.turn.requestId,
    current: async () => before === (await revision()),
  }
}

function localDir(store: AssignmentStore) {
  if (!store.agentConfigFile) throw new WorkstreamError('The agent needs its local configuration.')
  return dirname(store.agentConfigFile)
}

// This scope belongs to the guest, independent of the brief revision, day, chat thread and automation name.
function agentActions(store: AssignmentStore) {
  return actionJournal({ agentConfigFile: store.agentConfigFile, stateDir: localDir(store) }, 'agent', hash('agent'))
}

export const turnCheckpoint = z.object({
  duty: z.string(),
  resume: z.boolean(),
  cursor: z.uuid().optional(),
  receipts: z.string().optional(),
  inputs: z.string().optional(),
  waiting: z.boolean().optional(),
  summary: z.string(),
})

/** Poll outstanding approvals independently of discovery. An unchanged wait costs no model call. */
export async function prepareTurn(store: AssignmentStore, duty: string, saved?: z.infer<typeof turnCheckpoint>) {
  // A new brief invalidates continuation authority but must not replay consumed owner decisions.
  const previous = saved?.duty === duty ? saved : undefined
  const actions = agentActions(store)
  const events = await agentEvents(store, saved?.cursor)
  const history = await agentHistory(store, duty, actions)
  const appWakes = (await pendingAgentWakes(store)).filter((w) => !w.workspace || history.available(w.workspace))
  const newInput = history.version !== saved?.inputs && history.version !== hash('[]')
  await actions.recover()
  const signal = AbortSignal.timeout(15_000)
  await actions.reconcile(signal)
  const outstanding = () => actions.receipts().find(({ reference }) => reference && actions.pending(reference))
  const pending = outstanding()
  if (pending?.reference) await actions.stillWaiting(pending.reference, signal)
  // A reference is added after dispatch and parsed in schema order on restart.
  // Compare the receipt values, independent of the insertion order of those keys.
  const receipts = () =>
    hash(JSON.stringify(actions.receipts().map(({ id, state, reference }) => [id, state, reference])))
  const changed = newInput || !!appWakes.length || events.changed || receipts() !== previous?.receipts
  return {
    actions,
    events,
    appWakes,
    history,
    changed,
    resuming: !!(newInput || appWakes.length || events.followUp || previous?.resume || (previous?.waiting && changed)),
    record: (summary: string, resume: boolean) => ({
      duty,
      resume,
      summary,
      cursor: events.cursor,
      receipts: receipts(),
      inputs: history.version,
      waiting: !!outstanding() || actions.receipts().some(({ state }) => state === 'unconfirmed'),
    }),
  }
}

export async function agentMemory(store: AssignmentStore) {
  if (!store.agentConfigFile || !terminalGuest()) return
  const local = localDir(store)
  const [workspace, actions, missions] = await Promise.all([
    agentWorkspace(local).recall(),
    agentActions(store).recover(),
    recentAgentMissions(local),
  ])
  if (!workspace && !actions.length && !missions.length) return
  return { workspace, receipts: actions.slice(-16), missions }
}

const finish = z.strictObject({
  summary: Initiative.shape.summary,
  resume: z.boolean().describe('Continue unfinished work on the next Heartbeat, even without new events.'),
  nextDuty: Initiative.shape.nextDuty,
})
const track = z.strictObject({
  summary: Initiative.shape.summary,
  ...Initiative.shape.task
    .unwrap()
    .pick({ title: true, objective: true, due: true, quote: true, startReviewQuote: true, continueId: true }).shape,
})

export const turnLock = (store: AssignmentStore) => join(store.stateDir, 'initiative.lock')
export const turnDuty = (agent: AgentIdentity, profile: string, job: Heartbeat) =>
  hash(JSON.stringify([agent.name, agent.role, profile, job.name, job.brief]))

interface TurnInput {
  event: TurnEvent
  runtime: TurnRuntime
  readShared?: ReadShared
  duty: string
  store: AssignmentStore
  context: AgentWorkContext
  current: () => Promise<boolean>
  started: () => Promise<void>
  history: AgentHistory
  actions: ReturnType<typeof agentActions>
  signal: AbortSignal
}

type TurnResult = z.infer<typeof finish> & {
  response?: OwnerReply
  task?: NonNullable<z.infer<typeof Initiative>['task']>
}

export async function scheduledRuntime(
  host: AssignmentHost,
  agent: AgentIdentity,
  now: string,
  events: Awaited<ReturnType<typeof agentEvents>>,
): Promise<TurnRuntime> {
  const { guestAssignments } = await import('#service/handler/agents/assignments.ts')
  const { chatEvidence } = await import('./chatEvidence.ts')
  const { store } = host
  const { turns } = events
  return {
    store,
    now,
    turns,
    inspect: chatEvidence(store, guestAssignments(host), turns),
    apps: createAppsStore(join(store.stateDir, 'apps')),
    owner: { key: agent.folder ?? agentKey(agent.name), name: agent.name },
  }
}

/** The caller holds the same lock for every event that can change the agent's files or action history. */
export async function runAgentTurn({
  event,
  runtime,
  readShared,
  duty,
  store,
  context,
  current,
  started,
  actions,
  history,
  signal,
}: TurnInput): Promise<TurnResult> {
  if (!terminalGuest()) throw new WorkstreamError('Direct work requires a managed agent VM.')
  const local = localDir(store)
  const workspace = agentWorkspace(local)
  const limits = assignmentLimits(store.agentConfigFile)
  const revoked = new AbortController()
  const active = AbortSignal.any([signal, revoked.signal])
  async function check() {
    active.throwIfAborted()
    if (!(await current()) || !(await history.unchanged())) {
      const error = new WorkstreamError(
        'Work stopped because the agent’s instructions, permissions or active status changed.',
      )
      revoked.abort(error)
      throw error
    }
  }
  const terminal = agentTerminal(local, duty, check, limits.missions, undefined, history.available)
  await terminal.recover()
  const delegate = (mission: z.infer<typeof terminalMission>, build?: AppAttempt) =>
    terminal.delegate(mission, active, build)
  const chat = event === 'chat'
  let acted = false
  let handedOff = false
  let result: TurnResult | undefined
  let used = false
  async function once<T>(act: () => Promise<T>, work = true) {
    if (handedOff) return { error: 'A handoff is already prepared. Reply to the owner without taking a second action.' }
    if (used) return { error: 'Wait for the previous result before calling another tool.' }
    used = true
    await check()
    if (work && !acted) {
      await started()
      acted = true
    }
    active.throwIfAborted()
    try {
      const output = await act()
      await check()
      return output
    } catch (error) {
      active.throwIfAborted()
      return {
        error: error instanceof Error ? error.message.slice(0, 600) : 'Tool failed.',
        recovery: 'Inspect partial effects and receipts before retrying. Continue independent work.',
      }
    }
  }
  const fileInput = workspaceInput.extend({
    space: z
      .string()
      .optional()
      .describe('For existing files use the key from savedWorkspaces. Omit for your main workspace.'),
  })
  const output = brokerOutput()
  const tools: ToolSet = {
    workspace: tool({
      description:
        'Manage private UTF-8 files in your persistent VM workspace. Use relative paths. List without path for the root. Read pages with offset. Write to create, use the current version to replace, edit or move.',
      inputSchema: fileInput,
      execute: ({ request, space }: z.infer<typeof fileInput>) =>
        once(async () => {
          if (space) await history.use(space)
          return (space ? history.access(space) : workspace).request(request)
        }),
    }),
    save_note: tool({
      description:
        'Append a private finding or checkpoint to notes.md. The latest notes are available to future turns and chat.',
      inputSchema: noteInput,
      execute: ({ note }) => once(() => workspace.saveNote(note)),
    }),
    linked_folders: tool({
      description: folderDescription,
      inputSchema: z.strictObject({ request: folderAction }),
      execute: ({ request }, options) =>
        once(async () => output.remember(options.toolCallId, await actions.request(request, active))),
      toModelOutput: output.toModelOutput,
    }),
    agent_broker: tool({
      description: accountBrowserDescription + ' Use review.status for a pending action.',
      inputSchema: z.strictObject({ request: accountAction }),
      execute: ({ request }) =>
        once(async () => {
          if (chat && request.op !== 'accounts' && request.op !== 'review.status') {
            const { grounded } = await import('./broker/chat.ts')
            const listing = await actions.request({ op: 'accounts' }, active)
            if (!listing.ok || !grounded(request, String(context.message), listing.accounts ?? []))
              return { error: 'The current message must include the exact destination, account and text to send.' }
          }
          return actions.request(request, active)
        }),
    }),
    buy_item: tool({
      description: buyItemDescription,
      inputSchema: buyItemInput,
      // A capability or status lookup must not consume the owner's app-change handoff.
      execute: ({ request }) =>
        once(() => actions.purchase(request, active), request.action === 'buy' || request.action === 'propose'),
    }),
    ...datasetTools((request) =>
      once(async () => {
        const response = await actions.request({ op: 'dataset', request }, active)
        return response.dataset ? modelResult(response.dataset) : response
      }),
    ),
    ...calendarTools((request) =>
      once(async () => {
        const response = await actions.request({ op: 'calendar', request }, active)
        return response.calendar ?? { error: response.message }
      }),
    ),
    install_packages: tool({
      description: installDescription,
      inputSchema: installRequest,
      execute: (request) => once(() => installPackages(request, active)),
    }),
    delegate_to_terminal_agent: tool({
      description:
        terminalDescription +
        ' Reusing a completed objective returns its receipt. For recurring work, identify the specific occasion.',
      inputSchema: terminalMission,
      execute: (mission) => once(() => terminal.delegate(mission, active)),
    }),
    resume_terminal_mission: tool({
      description:
        'Continue the interrupted job with the same harness history. First check that it still matches the current brief and owner feedback.',
      inputSchema: z.strictObject({
        id: z
          .string()
          .regex(/^terminal-[1-9][0-9]*$/)
          .optional()
          .describe('Use an interrupted ID from missions to select a specific job.'),
      }),
      execute: ({ id }: { id?: string }) =>
        once(async () => {
          const pending = terminal.pending(id)
          if (!pending) return { error: 'There is no matching interrupted mission.' }
          await terminal.useMission(pending, history.use)
          return builder ? builder.resume(pending, delegate) : delegate(pending)
        }),
    }),
    finish_turn: tool({
      description: 'End this turn with a factual update for the owner. Set resume to continue unfinished work.',
      inputSchema: chat ? finish.omit({ nextDuty: true }) : finish,
      execute: (input) =>
        once(async () => {
          result = input
          return { done: true }
        }, false),
    }),
    track_work: tool({
      description:
        'End this turn by requesting an optional Work record for a distinct deliverable, start approval or continuation. Quote 8–600 exact characters of profile.',
      inputSchema: track,
      execute: ({ summary, ...task }: z.infer<typeof track>) =>
        once(async () => {
          result = { summary, resume: false, task: { ...task, sourceId: 'profile' } }
          return { requested: true }
        }, false),
    }),
  }
  // In a live conversation prepare_action binds tracking to the owner's verbatim words.
  if (chat) delete tools.track_work
  const reviewOnly = workPolicy(store.agentConfigFile).checkFirst && !history.approved.length
  const builder =
    !reviewOnly && runtime.apps && runtime.owner
      ? appBuilder(runtime.apps, runtime.owner, workspace, { history, terminal, findings: context.upgradeReview })
      : undefined
  if (builder) {
    Object.assign(
      tools,
      builder.tools((action, readOnly) => once(action, !readOnly), delegate),
    )
  }
  if (history.records.length)
    tools.share_progress = tool({
      description:
        'Record verified progress on a commitment by ID. Optionally ask one nonblocking question in Needs You and link an existing app. This cannot approve, submit or complete anything.',
      inputSchema: shareProgress,
      execute: (input) =>
        once(async () => {
          if (input.app && !(await builder?.ownsServer(input.app.slug)))
            return { error: 'Choose an available published app.' }
          return history.report(input, runtime.now)
        }),
    })
  if (history.records.length)
    tools.submit_result = tool({
      description:
        'Submit the final private draft for an existing commitment. Sky checks the evidence and enforces required owner review. This never publishes or sends the draft.',
      inputSchema: deliverable,
      execute: (input) =>
        once(() => history.submit(input, { actions, terminal, signal: active, now: runtime.now, checkCurrent: check })),
    })
  const openRequests = history.openRequests()
  if (openRequests.length)
    tools.withdraw_request = tool({
      description:
        'Withdraw your request for help or review by its exact openRequests ID whenever you no longer need the owner. This only removes the request. It never answers, approves or completes work.',
      inputSchema: z.strictObject({
        id: z.string().regex(/^[a-f0-9]{64}$/),
        reason: z.string().trim().min(1).max(500).optional(),
      }),
      execute: (input) =>
        once(() => history.withdraw(input.id, input.reason ?? 'I no longer need your help with this.', runtime.now)),
    })
  const reference = {
    ...context,
    commitments: history.records.length ? history.records : undefined,
    openRequests: openRequests.length ? openRequests : undefined,
    approvedApproaches: history.approved.length ? history.approved : undefined,
    savedWorkspaces: history.spaces.length ? history.spaces : undefined,
    reviewableApps: await builder?.reviewableApps(),
    publishedApps: await builder?.list(),
    workspace: { directory: workspace.directory, ...(await workspace.recall()) },
    receipts: actions.receipts().slice(-24),
    missions: terminal.coverage().slice(-12),
    interrupted: terminal.pending(),
    limits: { steps: limits.steps, missions: limits.missions, minutes: limits.minutes },
  }
  await check()
  let checking = false
  const watch = setInterval(async () => {
    if (checking) return
    checking = true
    try {
      await check()
    } catch (error) {
      revoked.abort(error)
    } finally {
      checking = false
    }
  }, 1000)
  try {
    const { runAgentSession } = await import('./chatSession.ts')
    const response = await runAgentSession(event, reference, active, readShared, runtime, {
      tools: reviewOnly
        ? {
            finish_turn: tools.finish_turn,
            ...(tools.track_work && { track_work: tools.track_work }),
            ...(tools.withdraw_request && { withdraw_request: tools.withdraw_request }),
          }
        : tools,
      maxSteps: limits.steps,
      summary: () => result?.summary,
      hasActed: () => acted || used,
      handoff: () => {
        handedOff = true
      },
      stopAfterStep: ({ steps }) => {
        used = false
        if (steps.at(-1)?.toolCalls.length !== 1) result = undefined
        return !!result
      },
    })
    await check()
    if (chat) {
      const waiting =
        acted &&
        actions
          .receipts()
          .some(({ state, reference }) => state === 'unconfirmed' || (reference && actions.pending(reference)))
      const resume = !!response.followUp || !!result?.resume || waiting
      return { summary: response.reply, resume, response: { ...response, followUp: resume } }
    }
    if (result) return result
    if (response.followUp) return { summary: response.reply, resume: true }
    throw new WorkstreamError('The agent ended without a progress update. I’ll recheck saved work on the next attempt.')
  } finally {
    clearInterval(watch)
  }
}

/** Chat may inspect work while another turn owns the tools. Never let two turns execute an effect concurrently. */
export async function replyToOwner(
  context: AgentWorkContext,
  signal: AbortSignal,
  readShared?: ReadShared,
  runtime?: TurnRuntime & {
    direct?: { heartbeat: () => Promise<Heartbeat | undefined>; started: () => Promise<void> }
  },
): Promise<OwnerReply> {
  const { challenge, runAgentSession } = await import('./chatSession.ts')
  const reply = () => runAgentSession('chat', context, signal, readShared, runtime)
  const direct = runtime?.direct
  if (!runtime || !direct || !managedGuest() || !terminalGuest() || challenge(String(context.message))) return reply()
  const { store } = runtime
  const identity = () => agentIdentity(readSkyConfigFile(store.agentConfigFile)?.parsed.agent)
  const agent = identity()
  const policy = workPolicy(store.agentConfigFile)
  const job = await direct.heartbeat()
  if (!agent || job?.status !== 'active' || policy.checkFirst || typeof context.profile !== 'string')
    return runAgentSession(
      'chat',
      { ...context, workPolicy: policy, heartbeat: job?.brief, status: job?.status },
      signal,
      readShared,
      runtime,
    )
  const duty = turnDuty(agent, context.profile, job)
  const limits = assignmentLimits(store.agentConfigFile)
  let acquired = false
  try {
    return await withLock(
      turnLock(store),
      async () => {
        acquired = true
        const actions = agentActions(store)
        const [events] = await Promise.all([agentEvents(store, undefined, true), actions.recover()])
        const result = await runAgentTurn({
          event: 'chat',
          history: await agentHistory(store, duty, actions),
          store,
          runtime,
          readShared,
          duty,
          actions,
          signal: AbortSignal.any([signal, AbortSignal.timeout(limits.minutes * 60_000)]),
          started: direct.started,
          current: async () => {
            const live = await direct.heartbeat()
            const current = identity()
            return (
              !!current &&
              live?.status === 'active' &&
              live.revision === job.revision &&
              JSON.stringify(workPolicy(store.agentConfigFile)) === JSON.stringify(policy) &&
              JSON.stringify(assignmentLimits(store.agentConfigFile)) === JSON.stringify(limits) &&
              turnDuty(current, await agentProfile(store), live) === duty
            )
          },
          context: {
            ...context,
            agent,
            role: agent.role,
            heartbeat: job.brief,
            workPolicy: policy,
            recentEvents: events.recent,
          },
        })
        return result.response!
      },
      false,
    )
  } catch (error) {
    if (!acquired && error instanceof FileError) return reply()
    throw error
  }
}
