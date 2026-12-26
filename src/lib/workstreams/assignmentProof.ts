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
// in direct instructions and first-person/status claims, including older verifiers without structured executions.
const localDeliverable =
  '(?:brief|draft|report|analysis|summary|memo|outline|plan|review|comparison|recommendation|write-?up|findings|document|deck|spec|specification|guide|audit|roadmap|proposal|table|list|assessment|breakdown|overview|notes|post-?mortem|deliverable|artifact|response|answer|result|checklist|matrix)'

const leadStrip =
  /^(?:please |then |and |also |next |finally |[-*•]\s*|\d+[.)]\s*|can you |could you |would you |go ahead and )+/i

const negatedAction =
  /^(?:buy|purchase|order|send|email|message|notify|deliver|submit|publish|post)\s+(?:nothing|no|none)\b/i

const claimNegation =
  /\b(?:no|not|never|haven't|hasn't|hadn't|wasn't|weren't|didn't|won't|wouldn't|can't|cannot|couldn't|unconfirmed|pending|if|before|without|to be|will be|failed to|unable to|declined|denied)\b/i

const firstPersonSubject = "(?:I|I've|I have|we|we've|we have|Sky|the agent|this agent)"
const thirdPartyActor =
  /\b(?:that|whether|after|before|when|while|because|manufacturer|supplier|vendor|seller|company|publisher|author|agency|regulator|store|client|customer|spokesperson|team|they|he|she)\b/i

type EffectRule = {
  operation: Execution['operation']
  imperative: RegExp
  verb: RegExp
  passive: RegExp
}

const effects: EffectRule[] = [
  {
    operation: 'purchase',
    imperative: new RegExp(
      '^(?:' +
        'buy(?!-?(?:in|out)\\b)(?!\\s+(?:link|links|button|buttons|page|pages|price|prices|option|options|box|rating|ratings|signal|signals|side)\\b)\\b' +
        '|purchase(?!\\s+(?:proposal|proposals|history|data|log|logs|report|reports|summary|analysis|review|option|options|plan|price|prices|comparison|order\\s+(?:history|data|log|report|analysis|number|id))\\b)\\b' +
        '|place\\s+(?:the\\s+|an?\\s+)?order\\b' +
        '|order(?!\\s+(?:of|by|in|to|matters|is|was|are|were)\\b)(?!\\s*:)(?!\\s+(?:the\\s+)?(?:rows|items|list|results|entries|steps|sections|table|tasks|records|events|timeline|operations|priorities|headings|columns|history|numbers?|ids?|status)\\b)\\s+(?:an?|the|some|one|two|three|four|five|it|them|\\d+)\\b(?!.*\\bby\\s+(?:date|time|name|price|rank|priority|size|score|alphabetical|ascending|descending)\\b)' +
        ')',
      'i',
    ),
    verb: /(?:bought|purchased|ordered(?!\s+(?:by|list|of)\b)(?!\s+(?:the\s+)?(?:rows|items|list|results|entries|steps|sections|table|tasks|records|events|timeline|operations|priorities|headings|columns)\b)(?!.*\bby\s+(?:date|time|name|price|rank|priority|size|score|alphabetical|ascending|descending)\b)|placed\s+(?:the\s+|an?\s+)?order)\b/i,
    passive:
      /\b(?:the\s+|an?\s+|my\s+|our\s+|your\s+)?(?:order|purchase)\s+(?:(?:is|was|has\s+been)\s+)?(?:confirmed|complete|completed|placed|finalized)\b/i,
  },
  {
    operation: 'send',
    imperative: new RegExp(
      '^(?:' +
        `send(?!\\s+(?:me|us)\\s+(?:an?\\s+|the\\s+)?(?:[\\w,-]+\\s+){0,6}${localDeliverable}\\b)\\b` +
        '|email(?!\\s+(?:of|for|from|in|on|is|was|are|with|address|addresses|draft|drafts|subject|subjects|template|templates|copy|body|text|outline|thread|threads|history|summary|analysis|review|list)\\b)\\s+\\S' +
        '|message(?!\\s+(?:of|for|from|in|on|is|was|are|with|body|text|draft|drafts|template|templates|thread|threads|history|count|id|ids|summary|analysis|review|list)\\b)\\s+\\S' +
        '|notify(?!\\s+(?:me|us)\\b)\\b' +
        `|deliver(?!\\s+(?:an?|the|this|my|our|your)?\\s*(?:[\\w,-]+\\s+){0,6}${localDeliverable}\\b)\\b.*\\b(?:to\\s+(?!me\\b|us\\b)|via\\s+(?:email|slack|sms|text|dm|message|channel|inbox)\\b)` +
        ')',
      'i',
    ),
    verb: new RegExp(
      '(?:sent|emailed|messaged|notified(?!\\s+(?:me|us)\\b)' +
        `|delivered(?!\\s+(?:an?|the|this|my|our|your)?\\s*(?:[\\w,-]+\\s+){0,6}${localDeliverable}\\b)(?=.*\\b(?:to\\s+(?!me\\b|us\\b)|via\\s+(?:email|slack|sms|text|dm|message|channel|inbox)\\b))` +
        ')\\b',
      'i',
    ),
    passive:
      /\b(?:the\s+|an?\s+|my\s+|our\s+)?(?:email|message|notification|alert|slack\s+message|reply)\s+(?:(?:is|was|has\s+been)\s+)?(?:sent|emailed|messaged|delivered)\b/i,
  },
  {
    operation: 'submit',
    imperative: new RegExp(
      '^(?:' +
        `submit(?!\\s+(?:an?\\s+|the\\s+)?(?:purchase|order)\\s+proposal\\b)(?!\\s+(?:your\\s+|the\\s+|an?\\s+)?(?:[\\w-]+\\s+){0,3}${localDeliverable}\\s+(?:here|to\\s+me|for\\s+(?:my\\s+|owner\\s+)?review)\\b)\\b` +
        '|publish(?!\\s+(?:date|dates|time|status|history|schedule|log|logs)\\b)\\b' +
        '|post(?!-)(?!\\s+(?:mortem|launch|hoc|release|event|incident|office|date|dates|time|script|processing|production|analysis|titles?|urls?|links?|ids?|counts?|body|text|drafts?|summary|summaries|history|metrics|stats)\\b)\\s+(?:it|them|this|that|an?|the|to|on|in)\\b' +
        ')',
      'i',
    ),
    verb: /(?:submitted|published(?!\s+(?:sources|prices|reports|articles)\b)|posted)\b/i,
    passive:
      /\b(?:the\s+|an?\s+|my\s+|our\s+)?(?:form|application|submission|listing)\s+(?:(?:is|was|has\s+been)\s+)?(?:submitted|published|posted)\b/i,
  },
  {
    operation: 'proposal',
    imperative: /^submit\s+(?:an?\s+|the\s+)?(?:purchase|order)\s+proposal\b/i,
    verb: /(?:submitted|created)\s+(?:an?\s+|the\s+)?(?:purchase|order)\s+proposal\b/i,
    passive:
      /\b(?:the\s+|an?\s+)?(?:purchase|order)\s+proposal\s+(?:(?:is|was|has\s+been)\s+)?(?:submitted|created)\b/i,
  },
]

function instructionClauses(text: string) {
  const clauses: string[] = []
  for (const sentence of text.split(/[\n.!?;]+/)) {
    const trimmed = sentence.trim()
    if (!trimmed) continue
    // Keep prohibited sentences intact so "Do not buy and send..." is never split into a bare imperative.
    const parts = /^(?:do not|don't|never)\b/i.test(trimmed)
      ? [trimmed]
      : trimmed.split(/,?\s+(?:and then|then|and)\s+/i)
    for (const part of parts) {
      const clean = part.trim().replace(leadStrip, '')
      if (clean && !negatedAction.test(clean)) clauses.push(clean)
    }
  }
  return clauses
}

function matchesClaim(sentence: string, rule: EffectRule) {
  const trimmed = sentence
    .trim()
    .replace(/^(?:[-*•]\s*|\d+[.)]\s*|(?:done|completed|update|status|summary|result)\s*:\s*)+/i, '')
  if (!trimmed || claimNegation.test(trimmed)) return false
  if (rule.passive.test(trimmed) && !/\bby\s+(?!me\b|us\b|sky\b|the\s+agent\b)/i.test(trimmed)) return true
  const leadVerb = new RegExp(
    `^(?:already\\s+|just\\s+|successfully\\s+|also\\s+)?(?:${rule.verb.source})(?!\\s*:)`,
    'i',
  )
  if (leadVerb.test(trimmed)) return true
  const direct = new RegExp(
    `(?:^|[,;:]\\s*|\\b(?:and|then)\\s+)${firstPersonSubject}\\s+(?:have\\s+|already\\s+|just\\s+|successfully\\s+|also\\s+|then\\s+)*(?:${rule.verb.source})`,
    'i',
  )
  if (direct.test(trimmed)) return true
  const compound = new RegExp(
    `(?:^|[,;:]\\s*)${firstPersonSubject}\\s+([^.!?;]{1,120})\\b(?:and|then)\\s+(?:already\\s+|just\\s+|successfully\\s+|also\\s+)*(?:${rule.verb.source})`,
    'i',
  )
  const match = compound.exec(trimmed)
  if (match && !thirdPartyActor.test(match[1])) return true
  return false
}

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
  const instructions = instructionClauses(brief)
  const claimSentences = report.split(/[\n.!?;]+/)
  // A verified Money proposal can be submitted for review without publishing a form.
  const forReview = /\bsubmit(?:ted)? (?:an? |the )?(?:purchase |order )?proposal\b/gi
  const normalize = (operation: Execution['operation'], text: string) =>
    operation === 'submit' && verified.has('proposal') ? text.replace(forReview, '') : text
  for (const rule of effects) {
    const { operation, imperative } = rule
    if (
      !instructions.some((s) => imperative.test(normalize(operation, s))) &&
      !claimSentences.some((s) => matchesClaim(normalize(operation, s), rule))
    )
      continue
    if (verified.has(operation)) continue
    problems.add('The ' + operation + ' needs a confirmed, item-specific broker receipt.')
  }
  return [...problems]
}
