import type { WizardAnswers } from '#lib/decisionWizard/answers.ts'
import type { WizardView } from '#lib/decisionWizard/session.ts'
import { futureRequest, FutureRequestError } from '../request.ts'

export type Draft = {
  answers: WizardAnswers
  step: string
  revision: number
  editId: string
  previous?: string
}

// Back can remount the same decision while an earlier component is still saving it.
const writes = new Map<string, Promise<unknown>>()
const drafts = new Map<string, Draft>()
const key = (url: string) => 'sky:pending' + url

export function trackWrite(url: string, settled: Promise<unknown>) {
  writes.set(url, settled)
  void settled.then(() => {
    if (writes.get(url) === settled) writes.delete(url)
  })
}

export function remember(url: string, draft?: Draft) {
  if (draft) drafts.set(url, draft)
  else drafts.delete(url)
  try {
    // Never put an instinct in browser storage, even before the person seals it.
    if (draft && !('instinct' in draft.answers)) sessionStorage.setItem(key(url), JSON.stringify(draft))
    else sessionStorage.removeItem(key(url))
  } catch {
    // Memory still covers navigation when storage is unavailable.
  }
}

function pendingDraft(url: string): Draft | undefined {
  if (drafts.has(url)) return drafts.get(url)
  try {
    const saved = JSON.parse(sessionStorage.getItem(key(url)) ?? 'null')
    if (saved?.answers && typeof saved.step === 'string' && typeof saved.editId === 'string') return saved
  } catch {
    // A damaged recovery copy cannot prevent loading the saved decision.
  }
  return undefined
}

/** A reload can interrupt either the latest edit or the preceding request it was queued behind.
 * Only retry against the original revision or a receipt for that exact preceding request. */
export async function resumeRun(url: string, discard: boolean) {
  await writes.get(url)
  let run = await futureRequest<WizardView>(url)
  const draft = pendingDraft(url)
  if (!draft) return { run }
  if (!discard) {
    for (let attempt = 0; attempt < 2 && run.lastEdit !== draft.editId; attempt++) {
      if (run.revision !== draft.revision && (!draft.previous || draft.previous !== run.lastEdit))
        return { run, draft, conflict: true }
      try {
        const { answers, step, editId } = draft
        run = await futureRequest<WizardView>(
          url + '/progress',
          { answers, step, editId, revision: run.revision, now: true },
          true,
        )
        break
      } catch (failure) {
        // The previous page's keepalive request may have landed between the GET and this POST.
        if (!(failure instanceof FutureRequestError && failure.code === 'wizard_changed'))
          return { run, draft, problem: (failure as Error).message }
        run = await futureRequest<WizardView>(url)
        if (attempt === 1 && run.lastEdit !== draft.editId) return { run, draft, conflict: true }
      }
    }
  }
  remember(url)
  return { run }
}
