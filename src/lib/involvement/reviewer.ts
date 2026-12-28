import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import type { AgentsHost } from '#lib/agents/host.ts'
import type { Handoff } from '#lib/coding/desktop.ts'
import { withProcessLockAt, writeJson } from '#lib/jobs/files.ts'
import { DIR_SKY_LOCAL } from '#shared/config/roots.ts'
import { epochMillisecondsNow } from '#universal/dates/nbdt/mod.ts'
import { wasApplied, type Application } from './application.ts'
import {
  contextRounds,
  response,
  reviewStage,
  reviewTools,
  type ConfirmReview,
  type Discussion,
  type ReviewReply,
  type ReviewTool,
} from './discussion.ts'
import { proposalStore, ReviewError } from './owner.ts'
import { checkReviewText, discussionCopy, ReviewPrivacyError } from './privacy.ts'
import { revisionOf, type ReviewProject } from './protocol.ts'
import { reviewCheckout } from './sky.ts'

export type ReviewLink = NonNullable<Handoff['discussion']>

export interface ReviewerOptions {
  host: Pick<AgentsHost, 'withAgent' | 'assignmentPort'>
  local: string
  link: ReviewLink
  project: ReviewProject
  trash: (file: string) => Promise<string>
  /** A fixed description of the failed check, or undefined when all passed. */
  check: (folder: string, signal: AbortSignal) => Promise<string | undefined>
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
    application: thread.application,
  }
}

function verifyRound(thread: Discussion, round: number) {
  if (thread.final)
    throw new ReviewError('The recommendation has already been delivered. Read the current review to continue.')
  if (round !== thread.rounds.length) throw new ReviewError('Read the current review before replying.')
}

// One instance per manually opened reviewer. Holding the VM lock during a model
// turn would stop the owner from canceling or even viewing the discussion.
export function reviewer({ host, local, link, project, check, trash, exchange, waitMs = 90_000 }: ReviewerOptions) {
  const { agent, registration, version, launch } = link
  const store = proposalStore(local, registration)
  // A round number alone doesn't distinguish an outstanding request from the
  // new patch that answers it. Read the latest diff in this session before using it.
  let read: { revision: string; head: string; through: number } | undefined
  type State = Awaited<ReturnType<typeof store.load>>
  function verifyRead({ revision, item }: State) {
    if (read?.revision !== revision || read.through < item.review.patch.length)
      throw new ReviewError('Read the entire current diff with read_proposal before continuing.')
    return read
  }
  type Proposer = { name: string; role: string }
  function locked<T>(run: (state: State, thread: Discussion, proposer: Proposer) => Promise<T>) {
    return host.withAgent(agent, async (current) => {
      if (current.registration !== registration) throw new ReviewError('The original agent has been replaced.')
      const state = await store.load(version)
      const { entry } = state
      if (entry.launch !== launch || !entry.discussion || entry.session?.destination.harness !== 'codex')
        throw new ReviewError('This review is no longer connected. Reopen it from Sky.')
      return run(state, entry.discussion, { name: current.name, role: current.role })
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
            checkReviewText({ message })
            let digest: string | undefined
            if (revision) {
              if (last.kind !== 'revision' || blocked || revision.review.base !== current.item.review.base)
                throw new Error('Unexpected revision.')
              project.validate(revision)
              await project.assess(revision)
              digest = revisionOf(revision)
              await writeJson(store.file(digest), revision)
              current.entry.title = revision.review.title
            }
            last.answer = { text: message, blocked, revision: digest }
          } catch (error) {
            last.answer = {
              text:
                error instanceof ReviewPrivacyError
                  ? error.message
                  : 'Sky rejected a reply or diff that could not be verified. Request corrected evidence.',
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
  async function requestApproval(signal: AbortSignal, confirm: ConfirmReview) {
    const plan = await locked(async (state, thread, proposer) => {
      if (!state.entry.session?.approval || thread.final?.recommendation !== 'ready')
        throw new ReviewError('A ready recommendation in an approval-enabled Codex tab is required.')
      if (thread.application && wasApplied(thread.application)) return { result: thread.application }
      const { head } = verifyRead(state)
      const { item, revision } = state
      try {
        const files = await reviewCheckout(project.folder, item, head, 'inspect')
        return { head, revision, files, item, name: proposer.name, before: JSON.stringify(thread) }
      } catch (error) {
        return { result: await blocked(state, thread, head, error) }
      }
    })
    if (plan.result) return plan.result
    const { files, revision, head, name } = plan
    const message = [
      'Apply ' + name + '’s reviewed fix to your local Sky checkout?',
      '“' + plan.item.review.title + '”',
      'Run bun run dev:check in a read-only sandbox. Leave changes unstaged and uncommitted.',
      'Revision ' + revision.slice(0, 12) + ' on ' + head.slice(0, 9),
      ...files,
    ].join('\n')
    // Release the registration lock while the owner reads the recommendation.
    // Approval is consumed here, never saved for a later run or another revision.
    const choice = await confirm(message, signal)
    signal.throwIfAborted()
    const result = await locked(async (state, thread) => {
      if (revision !== state.revision || JSON.stringify(thread) !== plan.before || read?.head !== head)
        throw new ReviewError('The review changed during approval. Read the proposal again.')
      if (choice !== 'accept') {
        thread.application = { head, revision, status: choice === 'decline' ? 'declined' : 'canceled' }
      } else {
        try {
          await withProcessLockAt(join(DIR_SKY_LOCAL, 'locks', 'review-sky'), () =>
            reviewCheckout(project.folder, state.item, head, { signal, trash }),
          )
        } catch (error) {
          return blocked(state, thread, head, error)
        }
        thread.application = { head, revision, status: 'applied' }
      }
      try {
        await state.save()
      } catch {
        if (thread.application.status !== 'applied')
          throw new ReviewError('No changes were applied. Couldn’t save your response in Sky.')
        // The write succeeded. Finish the checks and retry recording the
        // outcome below, even if the intermediate status could not be saved.
      }
      return thread.application
    })
    if (result.status !== 'applied') return result
    // Record the successful write before starting checks. A failed or interrupted
    // check must never cause an approved patch to be applied a second time.
    let detail = await check(project.folder, signal).catch(
      () => 'Couldn’t start the checks. Verify the Codex installation.',
    )
    if (!detail) {
      try {
        await reviewCheckout(project.folder, plan.item, head, 'verify')
      } catch {
        detail = 'The checkout no longer matches the approved revision. Review the current diff before continuing.'
      }
    }
    const checked: Application = detail
      ? { head, revision, status: 'failed', detail }
      : { head, revision, status: 'verified' }
    try {
      await locked(async (state, thread) => {
        if (
          state.revision === revision &&
          (thread.application?.status === 'applied' || JSON.stringify(thread) === plan.before)
        ) {
          thread.application = checked
          await state.save()
        }
      })
    } catch {
      // The owner can settle the request during validation. A closed or
      // replaced review cannot receive updates, but the terminal still can.
      checked.detail = [checked.detail, 'Changes were applied locally. Couldn’t update the saved review in Sky.']
        .filter(Boolean)
        .join(' ')
    }
    return checked
  }
  async function blocked(state: State, thread: Discussion, head: string, error: unknown) {
    const detail =
      error instanceof ReviewError || error instanceof ReviewPrivacyError
        ? error.message
        : 'Could not verify the checkout. Inspect the current revision and local edits before retrying.'
    const result: Application = { head, revision: state.revision, status: 'blocked', detail }
    thread.application = result
    await state.save()
    return result
  }
  let asking = false
  return async (tool: ReviewTool, args: unknown, signal: AbortSignal, confirm?: ConfirmReview) => {
    signal.throwIfAborted()
    if (tool === 'request_approval') {
      reviewTools.request_approval.parse(args)
      if (!confirm) throw new ReviewError('This review needs an interactive Codex tab to ask for approval.')
      if (asking) throw new ReviewError('Approval or verification is already in progress in this tab.')
      asking = true
      try {
        const application = await requestApproval(signal, confirm)
        return { application, applied: wasApplied(application) }
      } finally {
        asking = false
      }
    }
    if (tool === 'read_proposal') {
      const { offset = 0 } = reviewTools.read_proposal.parse(args)
      return locked(async ({ item: saved, revision }, thread, proposer) => {
        const { item, withheld } = discussionCopy(saved)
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
          proposer,
          project: project.name,
          owner: 'The person in this Codex conversation',
          assessment,
          revision,
          brief,
          ...(withheld.length && { withheld }),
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
      checkReviewText(final)
      return locked(async (current, thread) => {
        const { item, save, revision } = current
        if (JSON.stringify(final) === JSON.stringify(thread.final))
          return { delivered: true, revision, applied: wasApplied(thread.application) }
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
        return {
          delivered: true,
          revision,
          applied: false,
          next:
            final.recommendation === 'ready'
              ? 'Present this recommendation in the current tab and call request_approval now. Only the owner can accept.'
              : undefined,
        }
      })
    }
    if (tool === 'discuss_with_agent') {
      const input = reviewTools.discuss_with_agent.parse(args)
      checkReviewText(input)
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
