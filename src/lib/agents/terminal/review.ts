import type { ReviewWorker } from '#lib/involvement/discussion.ts'
import { checkReviewText } from '#lib/involvement/privacy.ts'
import { skyProposal, withReviewCheckout } from '#lib/involvement/sky.ts'
import { currentInstallation } from '#lib/upgrade/current.ts'
import { managedGuest } from '../managedGuest.ts'
import { betweenUpdates } from '../software/activity.ts'
import { runPiReview } from './pi.ts'

/** Continue from the exact proposal and its prior answers, even when the original
 * investigation has finished. No assignment supervisor or purchasing tools are involved. */
export function reviewInGuest(name: string): ReviewWorker {
  return async (...args) => {
    const installation = currentInstallation()
    if (!managedGuest() || !installation.headless) throw new Error('Only a managed agent can answer a review.')
    return betweenUpdates(() => checkoutReviewer(installation.code, name, runPiReview)(...args))
  }
}

export function checkoutReviewer(code: string, name: string, respond: typeof runPiReview): ReviewWorker {
  return (turn, item, signal, withheld = []) =>
    withReviewCheckout(code, item, async (dir, files) => {
      signal.throwIfAborted()
      const { title, problem, change, checks, risks, base } = item.review
      const revise = turn.kind === 'revision'
      const brief = JSON.stringify({
        proposer: name,
        title,
        problem,
        change,
        checks,
        risks,
        files,
        ...(withheld.length && { withheld }),
        conversation: turn.history,
        request: turn.kind,
        reviewer: turn.message,
      })
      const answer = await respond(dir, brief, revise, signal)
      signal.throwIfAborted()
      const { message, blocked } = answer
      checkReviewText(answer)
      if (!revise || blocked) return { message, blocked }
      const corrected = {
        title: answer.title ?? title,
        problem: answer.problem ?? problem,
        change: message,
        checks: answer.checks,
        risks: answer.risks,
      }
      if (!answer.files.length) {
        if (!withheld.length && corrected.title === title && corrected.problem === problem) return { message, blocked }
        // Keep the original patch byte-for-byte. The new brief still requires a fresh read and approval.
        const revision = { ...item, review: { ...item.review, ...corrected } }
        return { message, blocked, revision }
      }
      const revision = await skyProposal(dir, base, corrected, [...new Set([...files, ...answer.files])])
      if (revision.review.patch === item.review.patch)
        return { message: 'The proposed revision did not change the patch. ' + message.slice(0, 1900), blocked: true }
      return { message, blocked, revision }
    })
}
