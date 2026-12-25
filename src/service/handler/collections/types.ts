import type { SearchKind } from '../search/types.ts'

const manualFields = {
  series: 'Meeting series',
  tag: 'Tag',
  kind: 'Document type',
  project: 'Project',
  date: 'Date',
  until: 'Through',
  text: 'Text',
}
export const fields = { ...manualFields, query: 'Notebook query' }
export type Field = keyof typeof manualFields
export const fieldNames = Object.keys(manualFields) as Field[]
export type QueryRule = ['query', request: string, graphql: string]
export type ManualRule = [Field, string]
export type Rule = ManualRule | QueryRule
export interface Finding {
  id: string
  revision: string
  reason: string
  quote: string
}
export interface Discovery {
  findings: Finding[]
  examined: number
  candidates: number
}
export interface Filter {
  purpose?: string
  findings?: Finding[]
  rules: Rule[]
  join: 'all' | 'any'
  include: string[]
  exclude: string[]
  children?: string[]
  searchFiles?: boolean
}
// Older collections keep the editable request in the second slot of the query rule.
export const followUpSeparator = ' · Follow-up: '
export type QueryExchange = { request: string; graphql: string }
export const savedRequest = (q: string, history: QueryExchange[]) =>
  [...history.map(({ request }) => request), q].join(followUpSeparator)
export type QueryPlan = { rule: QueryRule; label: string }
export type Interpretation = { plan: QueryPlan | null }
export const blank: Filter = { rules: [], join: 'all', include: [], exclude: [] }
export const modes = {
  snapshot: 'Current documents only',
  review: 'Ask before sharing additions',
  live: 'Share new matches automatically',
}
export type Mode = keyof typeof modes
export type Definition = Filter & { name: string; description: string }
export type Saved = Definition & { id: string; revision: string; projectId?: string }
export interface Item {
  id: string
  title: string
  kind: SearchKind
  date?: string
  href: string
  text?: string
  reason?: string
  revision?: string
  files?: string[]
  warnings?: string[]
  copyGroup?: string
  edition?: string
  transcripts: string[]
  recordings: string[]
  missing: string[]
}
export interface Restrictions {
  withheld?: string[]
  // Pairs of source id and filename. Original document attachments are opt-in.
  allowFiles?: [string, string][]
  hideFiles?: [string, string][]
}
export type Selection = Restrictions & { ids: string[]; mode: Mode; recordings: boolean }
export interface Suggestion {
  rule: Rule
  rules: Rule[]
  count: number
}
export interface Matches {
  highlight?: string
  count: number
  rows: Item[]
  total: number
  options: Suggestion[]
  related?: Item[]
  labels?: string[]
  facets: [string, number][]
  missing: string[]
}
export interface Grant extends Restrictions {
  id: string
  invite?: string
  collection: string
  agent?: string
  name: string
  email?: string
  mode: Mode
  recordings: boolean
  approved: string[]
  skipped: string[]
  scope: string
}
export type Access = Omit<Grant, 'approved' | 'skipped' | 'scope'> & {
  count: number
  pending: Item[]
  inactive?: string[]
  link?: string
  paused: boolean
  status?: string
}
export type Summary = Saved & { count: number; access: Access[] }
export type Overview = { collections: Summary[]; problems: string[]; guest: boolean }
export type Review = {
  items: Item[]
  available: Item[]
  overlap?: { item: Item; collections: string[] }[]
  revision: string
  groups: { name: string; count: number }[]
}
export interface Passage {
  label: string
  text: string
  issue?: string
}
export type Extract = { name: string; text: string; parts: Passage[] }
export type Detail = {
  item: Item
  body: string
  files: Extract[]
  sections: Passage[]
  inspected: number[]
  revision: string
}
export type Evidence = {
  item: Item
  sourceId: string
  revision: string
  locations: string[]
  coverage: 'partial' | 'available'
  issues: string[]
  inspected: number[]
}
export type Edition = { version: string; created: string; sources: Evidence[]; collection: string }
export type Changes = { added: Evidence[]; removed: Evidence[]; changed: { before: Evidence; after: Evidence }[] }
export type History = { editions: Edition[]; current: Edition; changes: Changes; gaps: string[]; stale?: string }
export type Links = {
  id: string
  name: string
  approved?: Edition
  changes?: Changes
  gaps: string[]
  stale?: string
}[]
export type Audit = {
  collection: string
  name: string
  at: string
  action: string
  titles: string[]
  revisions: string[]
}
export type Expansion = { token: string; grants: { id: string; name: string; items: Item[] }[] }

export type Recipient = { agent: string } | { name: string; email: string }
export const count = (n: number, what = 'document') => n + ' ' + what + (n === 1 ? '' : 's')
export const kindLabel = (kind: string) =>
  kind === 'org' ? 'Organization' : kind.charAt(0).toUpperCase() + kind.slice(1)
export const ruleLabel = ([key, value]: Rule) =>
  key === 'kind'
    ? kindLabel(value)
    : key === 'date'
      ? 'Since ' + value
      : key === 'until'
        ? 'Through ' + value
        : key === 'text'
          ? '“' + value + '”'
          : value
