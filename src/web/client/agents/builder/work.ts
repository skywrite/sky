export type Handoff = (to: 'automation' | 'chat', request: string) => void

// A local hint, never a routing rule. A recurring decision can still belong to an agent.
const ownership =
  /\b(?:own(?:ership)?|responsible for|take charge of|steward|oversee|learn (?:my|our|which|how|from)|judge (?:what|which|when|whether)|decide (?:what|which|when|whether)|over time|build (?:our|my) reputation|manage (?:my|our) (?:inbox|team|relationships|portfolio))\b/i
const cadence =
  /\b(?:every|each|daily|weekly|monthly|hourly|annually|nightly|quarterly|weekdays|weekends|whenever|(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday)s|(?:once|twice) (?:a|per) (?:day|week|month))\b/i
const task =
  /\b(?:send|email|notify|draft|write|summari[sz]e|remind|create|prepare|make|check|generate|compile|list|extract|report|post|file|review|alert|forward|run|schedule|archive|log|back up|pull|sync|export|summary|digest|recap|reminder|press release|follow up)\b/i
const oneOff =
  /\b(?:today|tomorrow|tonight|this once|one[- ]off|this (?:week|month|launch|meeting|document|contract))\b/i
const assignment =
  /^(?:(?:please|help me|can you|could you|i (?:need|want) you to)\s+)?(?:write|draft|create|summari[sz]e|prepare|review|make|generate|translate|research|plan)\s+(?:a|an|the|this|that|one|me a)\s+\S/i

export function suggestedPath(text: string): 'automation' | 'chat' | 'agent' {
  const request = text.trim()
  if (!request || ownership.test(request)) return 'agent'
  if (cadence.test(request) && task.test(request)) return 'automation'
  if (/^(?:when|after|before|as soon as|if)\b.+[,;]\s*\w/i.test(request) && task.test(request)) return 'automation'
  if (oneOff.test(request) && task.test(request)) return 'chat'
  if (assignment.test(request) || /^i (?:need|want) an? (?:press release|summary|recap|draft|report)\b/i.test(request))
    return 'chat'
  return 'agent'
}
