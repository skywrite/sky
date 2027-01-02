import { z } from 'zod'
import { calendarAction, searchInput, type CalendarResult } from '#lib/calendar/protocol.ts'
import { datasetAction, type DatasetChange, type DatasetResult } from '#lib/datasets/protocol.ts'
import { cardAction, type CardSummary } from '#lib/money/cardProtocol.ts'
import { folderAction, type Resource, type Entry, type FolderChange } from '../folders/protocol.ts'
import { codexDiagnostic, describeCodexDiagnostic, type CodexRelayFailure } from '../inference/codexDiagnostic.ts'
import type { NotebookSharing, NotebookView } from '../notebookProtocol.ts'

const line = z
  .string()
  .trim()
  .min(1)
  .max(256)
  .refine((value) => !/\p{C}/u.test(value))
const id = z.uuid()
const provider = z.enum(['slack', 'gmail', 'telegram'])
const target = line
const audience = z.array(target).min(1).max(20)
const decision = z.enum(['off', 'review', 'allow'])
export const permissions = z.strictObject({
  targets: audience,
  read: z.boolean(),
  deliver: z.boolean(),
  draft: z.boolean(),
  send: decision,
})
export const preferences = z.strictObject({
  paused: z.boolean(),
  requestsPerHour: z.number().int().min(1).max(3600),
  network: z.enum(['observe', 'restrict', 'block']),
  destinations: z.array(z.string().trim().max(259)).max(100),
  monitor: z.boolean(),
  browserSites: z
    .array(
      z
        .string()
        .trim()
        .toLowerCase()
        .max(253)
        .regex(/^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,63}$/),
    )
    .max(32),
  publish: decision,
  signup: decision,
  publishAt: z.array(z.string().max(2048)).max(16).default([]),
  signupAt: z.array(z.string().max(2048)).max(16).default([]),
  auditor: z.boolean(),
})
export type Preferences = z.infer<typeof preferences>
export type Permissions = z.infer<typeof permissions>
export type Provider = z.infer<typeof provider>

const address = { account: id, target }
const text = z.string().trim().min(1).max(4000)
const compose = { ...address, text, subject: line.optional(), replyTo: line.optional() }
const url = z.url({ protocol: /^https$/ }).max(2048)
const form = z.strictObject({
  op: z.literal('submit'),
  requireReview: z.literal(true).optional(),
  purpose: z.enum(['publish', 'signup']),
  url,
  destination: url,
  fields: z
    .array(z.strictObject({ name: line, value: text }))
    .min(1)
    .max(12),
  form: z.number().int().min(0).max(50),
})
const send = z.strictObject({ op: z.literal('send'), requireReview: z.literal(true).optional(), ...compose })
const requestId = z
  .string()
  .trim()
  .min(1)
  .max(128)
  .regex(/^[A-Za-z0-9._:-]+$/)
const orderRef = z
  .string()
  .trim()
  .min(1)
  .max(160)
  .regex(/^[A-Za-z0-9._:-]+$/)
const currency = z.string().trim().min(2).max(12).toUpperCase()
const price = z.strictObject({ currency, minor: z.number().int().min(1).max(100_000_000) })
const listing = z.strictObject({
  url,
  seller: line,
  product: line,
  variant: line.optional(),
  quantity: z.number().int().min(1).max(20).default(1),
  observedPrice: price,
})
const delivery = {
  deliveryAddressId: orderRef.optional(),
  recipientLabel: line.optional(),
  shippingMinor: z.number().int().min(0).max(10_000_000).optional(),
  taxMinor: z.number().int().min(0).max(10_000_000).optional(),
}
export const accountAction = z.discriminatedUnion('op', [
  z.strictObject({ op: z.literal('review.status'), reference: id, byTurn: z.literal(true).optional() }),
  z.strictObject({ op: z.literal('accounts') }),
  z.strictObject({ op: z.literal('read'), ...address, query: line.optional(), thread: line.optional() }),
  z.strictObject({ op: z.literal('draft'), ...compose }),
  z.strictObject({ op: z.literal('openDraft'), ...address, reference: id }),
  send,
  z.strictObject({ op: z.literal('browse'), url }),
  form,
])
export const brokerToolAction = z.discriminatedUnion('op', [
  ...folderAction.options,
  ...accountAction.options,
  z.strictObject({ op: z.literal('purchasing.capabilities') }),
  z.strictObject({ op: z.literal('purchasing.propose'), requestId, listing, ...delivery }),
  z.strictObject({ op: z.literal('purchasing.quote'), orderRef, ...delivery }),
  z.strictObject({
    op: z.literal('purchasing.purchase'),
    requestId,
    orderRef,
    quoteRevision: z.number().int().min(1),
  }),
  z.strictObject({ op: z.literal('purchasing.buy'), requestId, listing, ...delivery }),
  z.strictObject({ op: z.literal('purchasing.status'), orderRef }),
  z.strictObject({ op: z.literal('purchasing.receipt'), orderRef }),
])
// Internal reports carry codes only. The owner supplies all visible copy and timestamps.
export const fallbackReason = z.enum(['rate_limit', 'sign_in', 'connection', 'provider', 'cli'])
export type FallbackReason = z.infer<typeof fallbackReason>
export const harnessFallback = z.strictObject({
  op: z.literal('harness.fallback'),
  reason: fallbackReason,
  relay: codexDiagnostic.optional(),
  phase: z.enum(['started', 'completed', 'partial', 'blocked', 'failed', 'interrupted']),
})
export type HarnessFallback = z.infer<typeof harnessFallback>

export function fallbackDetail({ reason, phase, relay }: HarnessFallback) {
  const cause = {
    rate_limit: 'Codex reached a rate limit.',
    sign_in: 'Codex needs a new sign-in.',
    connection: 'The Codex connection was interrupted.',
    provider: 'The Codex service was unavailable.',
    cli: 'The Codex CLI was unavailable.',
  }[reason]
  const result = {
    started: 'Starting Pi for this step.',
    completed: 'Pi completed the step.',
    partial: 'Pi returned a partial result.',
    blocked: 'Pi reported a blocker.',
    failed: 'Pi could not finish the step.',
    interrupted: 'Work with Pi was interrupted.',
  }[phase]
  return (relay ? describeCodexDiagnostic(relay) : cause) + ' ' + result
}

// Calendar has dedicated model tools. Only Heartbeat requests a preview.
export const action = z.discriminatedUnion('op', [
  ...brokerToolAction.options,
  ...cardAction.options,
  harnessFallback,
  z.strictObject({ op: z.literal('notebook.snapshot') }),
  z.strictObject({ op: z.literal('dataset'), request: datasetAction }),
  z.strictObject({ op: z.literal('calendar'), request: calendarAction }),
  z.strictObject({ op: z.literal('calendar.preview'), timezone: searchInput.shape.timezone }),
])
export type Action = z.infer<typeof action>
export type External = z.infer<typeof send> | z.infer<typeof form> | FolderChange | DatasetChange
const registration = z.string().min(1).max(128)
const base = { registration }
export const ownerCommand = z.discriminatedUnion('action', [
  z.strictObject({
    ...base,
    action: z.literal('notebook'),
    document: z.enum(['about', 'soul']),
    shared: z.boolean(),
    version: z.number().int(),
  }),
  z.strictObject({ ...base, action: z.literal('settings'), settings: preferences, version: z.number().int() }),
  z.strictObject({
    ...base,
    action: z.literal('connect'),
    provider,
    personal: z.boolean(),
    credential: z.string().trim().max(4096),
  }),
  z.strictObject({ ...base, action: z.literal('grant'), account: id, access: permissions, previous: id.nullable() }),
  z.strictObject({ ...base, action: z.literal('revoke'), account: id, grant: id }),
  z.strictObject({ ...base, action: z.literal('disconnect'), account: id }),
  z.strictObject({ ...base, action: z.literal('review'), id, approve: z.boolean() }),
  z.strictObject({ ...base, action: z.literal('login'), url }),
  z.strictObject({ ...base, action: z.literal('audit') }),
])
export type OwnerCommand = z.infer<typeof ownerCommand>
export type Account = { id: string; provider: Provider; identity: string; label: string; home: string }
export type Grant = Permissions & { account: string; id: string }
export type Review = {
  id: string
  at: number
  request: External
  version: string
  sender: string
  turn?: string
  folderScope?: string
  datasetBefore?: string
}
// The Mac allocates traces. A guest may report a chat turn for cross-reference
// only. It cannot select a trace, grant, actor, outcome, or approval.
// A successful lookup must never act as a receipt for work when review.status reconciles a turn.
export const turnRequest = z.strictObject({
  turn: z.uuid(),
  request: action.refine((input) => input.op !== 'notebook.snapshot'),
})
export type ActivityFacts = {
  codex?: CodexRelayFailure
  trace?: string
  actor?: 'owner' | 'agent' | 'system'
  evidence?: 'confirmed' | 'observed' | 'reported' | 'inferred' | 'unconfirmed'
  operation?: string
  policyVersion?: number
  permission?: string
  access?: Permissions
  controls?: Pick<Preferences, 'network' | 'monitor' | 'paused' | 'auditor' | 'publish' | 'signup' | 'requestsPerHour'>
  previousGrant?: string
  account?: { id: string; provider: Provider; label: string; owner: 'owner' | 'agent' }
  grant?: string
  target?: string
  approval?: string
  receipt?: string
  turn?: string
  workId?: string
  resultCount?: number
  endpoint?: { ip: string; port: number; transport: 'tcp' | 'udp'; host?: string }
  process?: { pid: number; parent: number; uid: number; name: string; start: string }
  match?: string
  citations?: string[]
  packages?: string[]
}
export type Activity = ActivityFacts & {
  version?: 2
  agent?: string
  id: string
  at: number
  source: 'policy' | 'message' | 'browser' | 'network' | 'linux' | 'audit' | 'software' | 'work'
  status: 'allowed' | 'denied' | 'review' | 'started' | 'complete' | 'failed' | 'warning' | 'observed'
  detail: string
  ref?: string
}
export type Coverage = Pick<Report, 'connected' | 'network' | 'heartbeat' | 'audited'> & {
  settings: Pick<Preferences, 'monitor' | 'paused' | 'auditor' | 'network'>
}
export type Message = { id: string; from: string; text: string; subject?: string; thread?: string }
export type Available = Pick<Account, 'id' | 'provider' | 'label'> & Permissions & { personal: boolean }
export type Result = {
  payment?: CardSummary
  calendar?: CalendarResult
  notebook?: NotebookView
  dataset?: DatasetResult
  diagnostic?: import('../diagnostic.ts').Diagnostic
  ok: boolean
  message: string
  folders?: Resource[]
  entries?: Entry[]
  folderVersion?: string
  folderCounts?: { readable: number; files?: number; topLevel?: number }
  after?: string
  image?: { mediaType: 'image/jpeg'; data: string }
  accounts?: Available[]
  messages?: Message[]
  content?: string
  reference?: string
  state?: string
  reason?: string
  retryAfterSeconds?: number
  capabilities?: Record<string, unknown>
  order?: Record<string, unknown>
}
export type Report = {
  settings: Preferences
  version: number
  accounts: Account[]
  grants: Grant[]
  pending: Review[]
  folderCount?: number
  notebook?: NotebookSharing
  calendarCount?: number
  activity: Activity[]
  fallback?: Pick<Activity, 'id' | 'at' | 'detail'>
  connected: boolean
  network: boolean
  heartbeat?: number
  audited?: number
  signIn?: string
  before?: string
  findings: Activity[]
}
