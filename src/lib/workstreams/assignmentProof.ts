import type { ActionAssessment, RequiredEffect } from './actionOutcome.ts'
import type { AssignmentActions } from './assignmentActions.ts'

type Receipt = ReturnType<AssignmentActions['receipts']>[number]
type Execution = NonNullable<ActionAssessment['executions']>[number]

function confirms(entry: Receipt, operation: Execution['operation']) {
  if (operation === 'proposal')
    return (
      entry.op.startsWith('purchasing.') &&
      !!entry.reference &&
      ['proposed', 'quoted', 'processing', 'needs_review', 'confirmed'].includes(entry.state)
    )
  if (operation === 'purchase')
    return entry.op.startsWith('purchasing.') && !!entry.reference && entry.state === 'confirmed'
  return entry.op === operation && (entry.state === 'completed' || entry.state === 'confirmed')
}

// A positive attestation is never a receipt. Keep a conservative second check for omitted operations
// in direct instructions and claims, including older verifiers without structured executions.
const effects: [Execution['operation'], RegExp, RegExp][] = [
  [
    'purchase',
    /^(?:buy|purchase|order(?! by\b)|place (?:the |an? )?order)\b/i,
    /\b(?:bought|purchased|ordered(?! (?:by|list)\b)|placed (?:the |an? )?order)\b|\border (?:is |was )?(?:confirmed|complete|placed)\b/i,
  ],
  [
    'send',
    /^(?:send|(?:email|message)(?! (?:draft|subject|template)\b)|notify|deliver)\b/i,
    /\b(?:sent|emailed|messaged|notified|delivered)\b/i,
  ],
  [
    'submit',
    /^(?:submit|publish|post)\b/i,
    /\b(?:submitted|published(?! (?:sources|prices|reports|articles)\b)|posted)\b/i,
  ],
  [
    'proposal',
    /^submit (?:an? |the )?(?:purchase|order) proposal\b/i,
    /\b(?:submitted|created) (?:an? |the )?(?:purchase|order) proposal\b/i,
  ],
]

export function executionGaps(
  brief: string,
  report: string,
  assessment: ActionAssessment,
  receipts: Receipt[],
  required: RequiredEffect[] = [],
) {
  const problems = new Set<string>()
  const verified = new Set<string>()
  const consumed = new Set<string>()
  const matched: RequiredEffect[] = []
  for (const { operation, actionId, target } of assessment.executions ?? []) {
    const entry = receipts.find((r) => r.id === actionId)
    if (!entry || entry.target !== target || !confirms(entry, operation) || consumed.has(actionId))
      problems.add('Missing matching broker receipt for ' + operation + ' · ' + target)
    else {
      matched.push({ operation, target })
      verified.add(operation)
      consumed.add(actionId)
    }
  }
  for (const { operation, target } of required) {
    const index = matched.findIndex((m) => m.operation === operation && m.target === target)
    if (index === -1) problems.add('No verified ' + operation + ' for ' + target)
    else matched.splice(index, 1)
  }
  const instructions = brief
    .split(/[\n.!?]+/)
    .map((s) => s.trim().replace(/^(?:please |then |and |[-*] |can you |could you )+/i, ''))
  const claims = report
    .split(/[\n.!?]+/)
    .filter(
      (s) =>
        !/\b(?:no|not|never|haven't|wasn't|didn't|unconfirmed|pending|if|before|without|cannot|to be|will be)\b/i.test(
          s,
        ),
    )
  // A verified Money proposal can be submitted for review without publishing a form.
  const forReview = /\bsubmit(?:ted)? (?:an? |the )?(?:purchase |order )?proposal\b/gi
  for (const [operation, imperative, claim] of effects) {
    const describes = (text: string, pattern: RegExp) =>
      pattern.test(operation === 'submit' && verified.has('proposal') ? text.replace(forReview, '') : text)
    if (!instructions.some((s) => describes(s, imperative)) && !claims.some((s) => describes(s, claim))) continue
    if (verified.has(operation)) continue
    problems.add('The ' + operation + ' needs a confirmed, item-specific broker receipt.')
  }
  return [...problems]
}
