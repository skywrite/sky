import { Instant } from '#universal/dates/nbdt/mod.ts'
import type { NeedsResponseItem } from './types.ts'

/** Unanswered messages older than 7 days automatically drop off Needs Response. */
export const NEEDS_RESPONSE_EXPIRY_DAYS = 7
export const NEEDS_RESPONSE_EXPIRY_HOURS = NEEDS_RESPONSE_EXPIRY_DAYS * 24

/**
 * Jev probability thresholds required to admit a conversation to Needs Response.
 * Tunable independently from Outbox's conservative pre-filter.
 */
export const NEEDS_RESPONSE_SCREEN_THRESHOLDS = {
  needsResponseMin: 0.5,
  ownerAddressedMin: 0.4,
} as const

export function isNeedsResponseExpired(ageHours: number, expiryDays = NEEDS_RESPONSE_EXPIRY_DAYS): boolean {
  return ageHours >= expiryDays * 24
}

export function passesNeedsResponseScreen(verdict: { needsResponse: number; ownerAddressed: number }): boolean {
  return (
    verdict.needsResponse >= NEEDS_RESPONSE_SCREEN_THRESHOLDS.needsResponseMin &&
    verdict.ownerAddressed >= NEEDS_RESPONSE_SCREEN_THRESHOLDS.ownerAddressedMin
  )
}

/** Show the largest available reward first, then the highest-scoring sender, then the newest message. */
export function sortNeedsResponseItems(items: readonly NeedsResponseItem[]): NeedsResponseItem[] {
  return items.toSorted(
    (a, b) =>
      b.points - a.points ||
      b.personScore - a.personScore ||
      Instant.compare(Instant.from(b.receivedAt), Instant.from(a.receivedAt)) ||
      a.id.localeCompare(b.id),
  )
}
