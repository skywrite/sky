import { randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import type { AgentsHost } from '#lib/agents/host.ts'
import type { Handoff } from '#lib/coding/desktop.ts'
import { writeJson } from '#lib/jobs/files.ts'
import { epochMillisecondsNow } from '#universal/dates/nbdt/mod.ts'
import {
  contextRounds,
  response,
  reviewStage,
  reviewTools,
  type Discussion,
  type ReviewReply,
  type ReviewTool,
} from './discussion.ts'
import { proposalStore, ReviewError } from './owner.ts'
import { revisionOf, type ReviewProject } from './protocol.ts'
import { checkReviewText } from './sky.ts'

export type ReviewLink = NonNullable<Handoff['discussion']>

export interface ReviewerOptions {
  host: Pick<AgentsHost, 'withAgent' | 'assignmentPort'>
  local: string
  link: ReviewLink
  project: ReviewProject
  exchange: (
    port: number,
    agent: string,
    version: string,
    id: string,
  ) => Promise<ReviewReply | 'unsupported' | 'unavailable' | undefined>
  waitMs?: number
}

function describe(thread: Discussion) {
  return {
    round: thread.rounds.length,
    stage: reviewStage(thread),
    problem: thread.problem,
    lastReply: thread.rounds.at(-1)?.answer,
    final: thread.final,
  }
}

function verifyRound(thread: Discussion, round: number) {
  if (thread.final)
    throw new ReviewError('The recommendation has already been delivered. Leave the decision to the owner.')
  if (round !== thread.rounds.length) throw new ReviewError('Read the current review before replying.')
}

// One instance per manually opened reviewer. Holding the VM lock during a model
// turn would stop the owner from canceling or even viewing the discussion.
export function reviewer({ host, local, link, project, exchange, waitMs = 90_000 }: ReviewerOptions) {
  const { agent, registration, version, launch } = link
  const store = proposalStore(local, registration)
  // A round number alone doesn't distinguish an outstanding request from the
  // new patch that answers it. Read the latest diff in this session before using it.
  let read: { revision: string; head: string; through: number } | undefined
  type State = Awaited<ReturnType<typeof store.load>>
  function verifyRead({ revision, item }: State) {
    if (read?.revision !== revision || read.through < item.review.patch.length)
      throw new ReviewError('Read the entire current diff with read_proposal before continuing.')
  }
  function locked<T>(run: (state: State, thread: Discussion) => Promise<T>) {
    return host.withAgent(agent, async (current) => {
      if (current.registration !== registration) throw new ReviewError('The original agent has been replaced.')
      const state = await store.load(version)
      const { entry } = state
      if (entry.launch !== launch || !entry.discussion || entry.session?.destination.harness !== 'codex')
        throw new ReviewError('This review is no longer connected. Reopen it from Sky.')
      return run(state, entry.discussion)
    })
  }
  async function wait(signal: AbortSignal) {
    const until = epochMillisecondsNow() + waitMs
    const state = await locked(async (_, thread) => thread)
    const pending = state.rounds.at(-1)
    if (state.final || !pending || pending.answer) return describe(state)
    let interruptions = 0
    do {
      signal.throwIfAborted()
      let reply: Awaited<ReturnType<typeof exchange>>
      let problem: string | undefined
      let help: Discussion['help']
      try {
        const port = await host.assignmentPort(agent, registration)
        reply = await exchange(port, agent, version, pending.id)
        if (reply === 'unsupported') {
          help = 'software'
          problem =
            'This agent needs a newer version of Sky to reply. Update it in About Sky, then ask Codex in Herdr to retry.'
        }
        if (reply === 'unavailable') {
          help = 'security'
          problem =
            'The agent cannot collect the question. Check its connection and pause settings, then ask Codex in Herdr to retry.'
        }
      } catch {
        help = 'machine'
        problem =
          'Cannot reach the original agent. Check that it is running, then ask Codex in Herdr to retry the pending question.'
      }
      signal.throwIfAborted()
      // A brief VM or broker restart should not require anyone to relay the
      // question. Reuse its receipt while this one tool invocation is active.
      if (problem && help !== 'software' && interruptions++ < 2 && epochMillisecondsNow() + 5000 < until) {
        await delay(5000, undefined, { signal })
        continue
      }
      const result = await locked(async (current, thread) => {
        const last = thread.rounds.at(-1)
        if (thread.final || !last || last.id !== pending.id || last.answer) return describe(thread)
        if (reply && typeof reply !== 'string') {
          try {
            const { revision, message, blocked } = response.parse(reply)
            checkReviewText(message)
            let digest: string | undefined
            if (revision) {
              if (last.kind !== 'revision' || blocked || revision.review.base !== current.item.review.base)
                throw new Error('Unexpected revision.')
              checkReviewText(...Object.values(revision.review))
              project.validate(revision)
              await project.assess(revision)
              digest = revisionOf(revision)
              await writeJson(store.file(digest), revision)
            }
            last.answer = { text: message, blocked, revision: digest }
          } catch {
            last.answer = {
              text: 'Sky rejected a reply or diff that could not be verified. Request corrected evidence.',
              blocked: true,
            }
          }
        }
        if (thread.problem !== problem || last.answer) {
          thread.problem = problem
          thread.help = help
          await current.save()
        }
        if (last.answer || problem) return describe(thread)
      })
      if (result) return result
      const remaining = until - epochMillisecondsNow()
      if (remaining <= 0) break
      await delay(Math.min(5000, remaining), undefined, { signal })
    } while (epochMillisecondsNow() < until)
    return locked(async (_, thread) => ({
      ...describe(thread),
      next:
        reviewStage(thread) === 'waiting'
          ? 'Still working. Call wait_for_agent again without sending another message.'
          : undefined,
    }))
  }
  return async (tool: ReviewTool, args: unknown, signal: AbortSignal) => {
    signal.throwIfAborted()
    if (tool === 'read_proposal') {
      const { offset = 0 } = reviewTools.read_proposal.parse(args)
      return locked(async ({ item, revision }, thread) => {
        const { patch, ...brief } = item.review
        const end = offset + 16_000
        const assessment = await project.assess(item)
        if (!read || read.revision !== revision || read.head !== assessment.head)
          read = { revision, head: assessment.head, through: 0 }
        if (offset > read.through) throw new ReviewError('Read from the beginning or use the previous nextOffset.')
        signal.throwIfAborted()
        read.through = Math.max(read.through, end)
        return {
          ...describe(thread),
          proposer: agent,
          assessment,
          revision,
          brief,
          nextOffset: end < patch.length ? end : null,
          patch: patch.slice(offset, end),
          history:
            offset === 0
              ? thread.rounds.slice(-contextRounds).map(({ kind, message, answer }) => ({ kind, message, answer }))
              : undefined,
        }
      })
    }
    if (tool === 'propose_final_fixes') {
      const final = reviewTools.propose_final_fixes.parse(args)
      checkReviewText(final.summary, final.fixes, final.checks, final.risks)
      return locked(async (current, thread) => {
        const { item, save, revision } = current
        if (JSON.stringify(final) === JSON.stringify(thread.final)) return { delivered: true, revision, applied: false }
        verifyRound(thread, final.round)
        verifyRead(current)
        const last = thread.rounds.at(-1)
        if (!last?.answer) throw new ReviewError('Discuss the proposal with the agent and wait for its reply first.')
        if (final.recommendation === 'ready') {
          if (last.answer?.blocked) throw new ReviewError('Resolve the blocked reply or report the remaining issue.')
          const check = await project.assess(item)
          if (check.head !== read?.head)
            throw new ReviewError(
              'The checkout changed. Read the current proposal and check the new commit before recommending it.',
            )
          if (check.check === 'conflict' || check.check === 'present')
            throw new ReviewError('The patch conflicts or is already present. Explain that in the recommendation.')
        }
        signal.throwIfAborted()
        thread.final = final
        await save()
        return { delivered: true, revision, applied: false }
      })
    }
    if (tool === 'discuss_with_agent') {
      const input = reviewTools.discuss_with_agent.parse(args)
      checkReviewText(input.message)
      await locked(async (current, thread) => {
        const { revision, save } = current
        const last = thread.rounds.at(-1)
        if (last && !last.answer && !thread.final && last.kind === input.kind && last.message === input.message) return
        verifyRound(thread, input.round)
        verifyRead(current)
        if (last && !last.answer) throw new ReviewError('Wait for the current reply before sending another question.')
        signal.throwIfAborted()
        // An opaque delivery ticket, scoped to this registration, proposal and round.
        thread.rounds.push({ id: randomUUID(), against: revision, kind: input.kind, message: input.message })
        delete thread.problem
        delete thread.help
        await save()
      })
    } else {
      reviewTools.wait_for_agent.parse(args)
    }
    return wait(signal)
  }
}
