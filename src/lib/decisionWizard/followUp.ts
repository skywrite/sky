import type { DecidingAnswers } from './answers.ts'
import { checkKind, deferred, eligible, needsRelevance, type Question, type ResearchSource } from './guidance.ts'
import type { DecidingPlan } from './plan.ts'

/** Questions are append-only. Linking by decision name keeps the link useful after its run is gone.
 * The extra path segment distinguishes a check from a made decision's first step. */
export const assumptionHref = (name: string, at: number) =>
  '/future/decisions/' + encodeURIComponent(name) + '/assumptions/' + at

export function verificationTodo(name: string, at: number, text: string) {
  const label = text.replace(/\s+/g, ' ').trim().replace(/\\/g, '').replace(/\[/g, '(').replace(/\]/g, ')')
  return '[' + label + '](' + assumptionHref(name, at) + ')'
}

export function linkedAssumption(raw: string) {
  const match = /\]\(\/future\/decisions\/([^/()]+)\/assumptions\/(\d+)\)/.exec(raw)
  if (!match) return
  try {
    return { name: decodeURIComponent(match[1]!), at: Number(match[2]) }
  } catch {
    return
  }
}

export function verification(plan: DecidingPlan, answers: DecidingAnswers, at: number) {
  const q = plan.guide?.questions[at]
  const check = answers.checks?.[at]
  if (!q || checkKind(q, check) === 'prediction' || deferred(check) || needsRelevance(q, check)) return
  if (check?.result && check.result !== 'open') return
  if (q.option !== null && !eligible(plan, answers).includes(q.option)) return
  return q
}

export function markReviewed(q: Question) {
  if (q.research) q.research.unread = 0
  if (q.todo) delete q.todo.review
}

export function reviewAt(plan: DecidingPlan, answers: DecidingAnswers) {
  return (
    plan.guide?.questions.findIndex(
      (q, at) => !!(q.research?.unread || q.todo?.review) && !!verification(plan, answers, at),
    ) ?? -1
  )
}

/** Only collapse the same quote from the same file. A longer excerpt can contradict the shorter one. */
export function addSources(q: Question, sources: ResearchSource[], day: string) {
  const key = (s: ResearchSource) => s.file + '\n' + s.quote.replace(/\s+/g, ' ').trim().toLowerCase()
  const seen = new Set(q.sources.map(key))
  const fresh = sources.filter((source) => {
    const id = key(source)
    if (seen.has(id)) return false
    seen.add(id)
    return true
  })
  if (fresh.length) {
    q.sources.unshift(...fresh)
    q.finding = ''
    q.research = { day, added: fresh.length, unread: (q.research?.unread ?? 0) + fresh.length }
  }
  return fresh.length
}
