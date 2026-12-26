import { z } from 'zod'
import { defaultWorkPolicy, WorkPolicy } from './workPolicy.ts'

// Read v1 only at persisted-data boundaries. Never enable a previously ineffective spending permission.
export const storedWorkPolicy = z.union([
  WorkPolicy,
  WorkPolicy.extend({ version: z.literal(1), autonomous: z.boolean() }).transform(
    ({ autonomous, ...saved }): WorkPolicy => ({
      ...saved,
      version: 2,
      automaticCheckout: autonomous && saved.automaticCheckout,
    }),
  ),
])

// Only remove complete blocks emitted by the old builder. An owner's writing outside
// these sections, including the same words in a custom instruction, must survive.
const oldSuggest = 'Suggest new work within this role. Wait for my go-ahead.'
const suggest =
  'Start and continue useful work within this role and your existing permissions. Ask when blocked or when a specific action needs my approval.'
const propose = 'Identify useful work within this role and propose the approach for my review.'
const onRequest = 'Wait for an explicit request. Follow through on accepted work and ask if blocked.'
const check = 'Confirm the approach with me before drafting.'
const review = 'Bring me the result for final review.'
const finish = 'Finish independently after verification unless I request final review.'
const tools = 'Use granted tools to carry out assigned work. Follow my approval rules for each action.'
const checkout = 'Use automatic checkout only for authorized purchases within my Money rules.'

export function migrateBuiltBrief(text: string) {
  const block = /^### Initiative\r?\n\r?\n([^\r\n]+)\r?\n\r?\n### Approvals\r?\n\r?\n/m
  const match = block.exec(text)
  if (!match) return
  const [, initiative] = match
  if (![oldSuggest, suggest, propose, onRequest].includes(initiative)) return
  // Reject ambiguous or edited blocks instead of interpreting the rest of the profile.
  const rest = text.slice(match.index + match[0].length)
  if (block.test(rest)) return
  const heading = rest.search(/\r?\n\r?\n#{1,3} /)
  const approvals = heading < 0 ? rest.trimEnd() : rest.slice(0, heading)
  const lines = approvals.replaceAll('\r\n', '\n').split('\n\n')
  const previous = lines.length === 1 && [check, review].includes(lines[0])
  const selected = [
    tools,
    ...(lines.includes(check) ? [check] : []),
    ...(lines.includes(checkout) ? [checkout] : []),
    lines.at(-1) === review ? review : finish,
  ]
  if (!previous && lines.join('\n') !== selected.join('\n')) return
  const policy: WorkPolicy = {
    ...defaultWorkPolicy,
    initiative: initiative !== onRequest,
    checkFirst: lines.includes(check) || initiative === propose,
    // The original builder appended final review whenever approach review was unchecked.
    autoComplete: previous || !lines.includes(review),
  }
  return {
    text: text.slice(0, match.index).trimEnd() + rest.slice(approvals.length),
    policy,
    generatedHold: initiative === oldSuggest && !policy.checkFirst,
  }
}
