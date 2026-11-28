import type { Document } from '#shared/models/Markdown/mod.ts'
import {
  matchesAwaitingFirstStep,
  matchesContains,
  matchesDateGte,
  matchesDateLte,
  matchesDecided,
  matchesDecidedGte,
  matchesInForce,
  matchesPending,
} from '../filters/mod.ts'
import {
  type ActivityFilter,
  type EntitySpec,
  type InvolvesFilter,
  type NameResolver,
  type TagFilter,
  type TextFilter,
  docBase,
  getField,
  getOptionalStringField,
  getStringField,
  matchesActivityFilter,
  matchesInvolvesFilter,
  matchesTagFilter,
  matchesTextFilter,
  perRow,
} from './shared.ts'

export interface DecisionFilter extends TagFilter, TextFilter, InvolvesFilter, ActivityFilter {
  nameContains?: string
  pending?: boolean
  inForce?: boolean
  decided?: boolean
  /** Made on or after this day (YYYY-MM-DD) */
  decidedGte?: string
  /** Made, with a first step that is not done yet */
  awaitingFirstStep?: boolean
  identifiedGte?: string
  identifiedLte?: string
}

export function matchesDecisionFilter(doc: Document, filter: DecisionFilter, resolveNames?: NameResolver): boolean {
  if (filter.nameContains && !matchesContains(doc, 'name', filter.nameContains)) return false
  if (filter.pending === true && !matchesPending(doc)) return false
  if (filter.inForce === true && !matchesInForce(doc)) return false
  if (filter.decided === true && !matchesDecided(doc)) return false
  if (filter.decidedGte && !matchesDecidedGte(doc, filter.decidedGte)) return false
  if (filter.awaitingFirstStep === true && !matchesAwaitingFirstStep(doc)) return false
  // Each bound applies on its own — same one-ended contract as dateGte/dateLte.
  if (filter.identifiedGte && !matchesDateGte(doc, filter.identifiedGte)) return false
  if (filter.identifiedLte && !matchesDateLte(doc, filter.identifiedLte)) return false
  if (!matchesTagFilter(doc, filter)) return false
  if (!matchesInvolvesFilter(doc, filter, resolveNames)) return false
  if (!matchesTextFilter(doc, filter)) return false
  if (!matchesActivityFilter(doc, filter)) return false
  return true
}

export function docToDecision(doc: Document, path: string) {
  const decided = getField(doc, 'decided')
  const identified = getField(doc, 'identified')
  const target = getField(doc, 'target')
  return {
    name: getStringField(doc, 'name'),
    summary: getOptionalStringField(doc, 'summary'),
    identified: identified != null ? String(identified) : null,
    target: target != null ? String(target) : null,
    decided: decided != null ? String(decided) : null,
    isPending: matchesPending(doc),
    inForce: matchesInForce(doc),
    ...docBase(doc, path),
  }
}

export default {
  type: 'decision',
  matches: (doc, filter, path, ctx) => matchesDecisionFilter(doc, filter, ctx.resolveNames),
  mapper: () => perRow(docToDecision),
} satisfies EntitySpec<DecisionFilter, ReturnType<typeof docToDecision>>
