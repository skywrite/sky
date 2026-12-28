import { reviewBrief, type InvolvementRequest, type ReviewBrief } from './protocol.ts'

const unsafe =
  /-----BEGIN [A-Z ]*PRIVATE KEY-----|\b(?:sk-[A-Za-z0-9_-]{20,}|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_\w{20,}|xox[baprs]-[\w-]{10,}|AKIA[A-Z0-9]{16})|(?:password|api[_-]?key|secret|access[_-]?token)\s*[:=]\s*["'][^"'\s]{10,}["']/i
const privatePath =
  /(?:^|[^\p{L}\p{N}_./])(?:\/Users\/|\/home\/[^/]+\/(?:\.sky|Sky(?:-Data)?)\/|~\/(?:\.sky|Sky(?:-Data)?)\/)/iu

const descriptions = reviewBrief.keyof().options
const fields = [...descriptions, 'patch', 'message', 'summary', 'fixes'] as const
type Field = (typeof fields)[number]

// Only fixed field names and reasons may cross the VM boundary. Never include the offending value.
export class ReviewPrivacyError extends Error {
  constructor(field: Field, reason: 'a private path' | 'a possible credential') {
    super('Sky found ' + reason + ' in the ' + field + ' field. Remove it and retry.')
  }
}

export function checkReviewText(values: Partial<Record<Field, string>>) {
  for (const field of fields) {
    const value = values[field]
    if (!value) continue
    if (unsafe.test(value)) throw new ReviewPrivacyError(field, 'a possible credential')
    if (privatePath.test(value)) throw new ReviewPrivacyError(field, 'a private path')
  }
}

export function displayTitle(title: string) {
  return privatePath.test(title) || unsafe.test(title) ? 'Proposal title withheld' : title
}

// Older builds accepted private paths in the brief. Mask them only on a copy of a verified saved
// proposal. The original digest still identifies the request. Never mask or rewrite the patch.
export function discussionCopy(item: InvolvementRequest) {
  const review = { ...item.review }
  const withheld: (keyof ReviewBrief)[] = []
  for (const field of descriptions) {
    if (unsafe.test(review[field])) throw new ReviewPrivacyError(field, 'a possible credential')
    if (privatePath.test(review[field])) {
      withheld.push(field)
      review[field] = 'Private path withheld. Request a revision to correct the ' + field + ' field.'
    }
  }
  return { item: { ...item, review }, withheld }
}
