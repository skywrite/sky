import { join } from 'node:path'
import { readJson, withProcessLockAt, writeJson } from '#lib/jobs/files.ts'
import { discussionKey, response, reviewMessage, type ReviewReply, type ReviewWorker } from './discussion.ts'
import { checkReviewText, discussionCopy, ReviewPrivacyError } from './privacy.ts'
import { request, revisionOf, version } from './protocol.ts'
import { checkSubmission } from './sky.ts'

export interface Respondent {
  collect: (original: string, id: string) => Promise<unknown>
  work: ReviewWorker
  hold: () => () => void
  timeoutMs: () => number
}

export class ReviewUnavailable extends Error {}

// A retry may read a receipt saved before the current privacy rules took effect.
function checkedReply(value: unknown): ReviewReply {
  const reply = response.parse(value)
  try {
    checkReviewText({ message: reply.message })
    if (reply.revision) checkSubmission(reply.revision)
    return reply
  } catch (error) {
    if (error instanceof ReviewPrivacyError) return { blocked: true, message: error.message }
    throw error
  }
}

export async function collectFromOwner(local: string, original: string, id: string) {
  const options = {
    unix: join(local, 'broker.sock'),
    method: 'POST',
    redirect: 'error' as const,
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ op: 'review.collect', version: original, id }),
    signal: AbortSignal.timeout(6000),
  }
  const reply = await fetch('http://localhost/request', options)
  if (!reply.ok) return null
  return (await reply.json()).review
}

/** Guest-side delivery. An HTTP client can only wake delivery by ID. Only the
 * private owner broker supplies the text. A repeat poll reads the same receipt. */
export function reviewReplies(dir: string, isOpen: (version: string) => Promise<boolean>, agent: Respondent) {
  const running = new Map<string, AbortController>()
  const failed = new Map<string, string>()
  const evidence = (key: string) => join(dir, version.parse(key) + '.json')
  async function discuss(original: string, id: string): Promise<ReviewReply | undefined> {
    discussionKey.parse({ version: original, id })
    if (!(await isOpen(original))) throw new Error('The proposal has closed.')
    const root = join(dir, 'replies', original)
    const file = join(root, id + '.json')
    const saved = await readJson(file)
    if (saved) return checkedReply(saved)
    if (running.has(original)) return
    const previous = failed.get(original)
    failed.delete(original)
    if (previous === id) throw new ReviewUnavailable('The agent cannot collect the question.')
    const controller = new AbortController()
    running.set(original, controller)
    const release = agent.hold()
    // Never hold up the host's check while a model is working. A service restart
    // can recover the same turn from its original evidence on the next check.
    void withProcessLockAt(root, async () => {
      if (await readJson(file)) return
      const collected = reviewMessage.safeParse(await agent.collect(original, id))
      if (!collected.success || collected.data.version !== original || collected.data.id !== id)
        throw new ReviewUnavailable()
      const turn = collected.data
      if (controller.signal.aborted || !(await isOpen(original))) return
      const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(agent.timeoutMs())])
      let reply: ReviewReply
      try {
        const savedItem = request.parse(await readJson(evidence(turn.against)))
        if (revisionOf(savedItem) !== turn.against) throw new Error('The proposed files changed.')
        const { item, withheld } = discussionCopy(savedItem)
        checkSubmission(item)
        reply = checkedReply(await agent.work(turn, item, signal, withheld))
        signal.throwIfAborted()
        if (reply.revision) {
          if (turn.kind !== 'revision' || reply.blocked || reply.revision.review.base !== item.review.base)
            throw new Error('Unexpected revision.')
          for (const field of withheld) {
            if (reply.revision.review[field] === item.review[field])
              throw new ReviewPrivacyError(field, 'a private path')
          }
          await writeJson(evidence(revisionOf(reply.revision)), reply.revision)
        }
      } catch (error) {
        // Never send model exceptions, command output or file paths to the reviewer.
        reply = {
          blocked: true,
          message: signal.aborted
            ? 'The agent reached its time limit. Ask for a smaller check.'
            : error instanceof ReviewPrivacyError
              ? error.message
              : 'The agent could not verify a reply. Check the agent’s review model and private checkout before retrying.',
        }
      }
      if (!controller.signal.aborted && (await isOpen(original))) await writeJson(file, reply)
    })
      .catch(() => {
        // Surface a disconnected or paused broker on the next check. A later
        // retry still uses the same ticket and never sends a second question.
        if (!controller.signal.aborted) failed.set(original, id)
      })
      .finally(() => {
        running.delete(original)
        release()
      })
    return
  }
  return {
    discuss,
    cancel(original: string) {
      failed.delete(original)
      running.get(original)?.abort()
    },
  }
}
