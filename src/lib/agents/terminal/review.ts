import type { ReviewWorker } from '#lib/involvement/discussion.ts'
import { checkReviewText, skyProposal, withReviewCheckout } from '#lib/involvement/sky.ts'
import { currentInstallation } from '#lib/upgrade/current.ts'
import { managedGuest } from '../managedGuest.ts'
import { betweenUpdates } from '../software/activity.ts'
import { runPiReview } from './pi.ts'

/** Continue from the exact proposal and its prior answers, even when the original
 * investigation has finished. No assignment supervisor or purchasing tools are involved. */
export function reviewInGuest(name: string): ReviewWorker {
  return async (turn, item, signal) => {
    const installation = currentInstallation()
    if (!managedGuest() || !installation.headless) throw new Error('Only a managed agent can answer a review.')
    return betweenUpdates(() => checkoutReviewer(installation.code, name, runPiReview)(turn, item, signal))
  }
}

export function checkoutReviewer(code: string, name: string, respond: typeof runPiReview): ReviewWorker {
  return (turn, item, signal) =>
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
        conversation: turn.history,
        request: turn.kind,
        reviewer: turn.message,
      })
      const answer = await respond(dir, brief, revise, signal)
      signal.throwIfAborted()
      const { message, blocked } = answer
      checkReviewText(message, answer.checks, answer.risks)
      if (!revise || blocked || !answer.files.length) return { message, blocked }
      const revision = await skyProposal(
        dir,
        base,
        {
          title,
          problem,
          change: message,
          checks: answer.checks,
          risks: answer.risks,
        },
        [...new Set([...files, ...answer.files])],
      )
      if (revision.review.patch === item.review.patch)
        return { message: 'The proposed revision did not change the patch. ' + message.slice(0, 1900), blocked: true }
      return { message, blocked, revision }
    })
}
