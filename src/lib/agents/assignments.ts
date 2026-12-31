import { z } from 'zod'
import { AssignmentPreview } from '#lib/agents/work/types.ts'
import { ItemDecision } from '#lib/views/decisions.ts'
import { AppSlug, AssignmentView, RequestApp } from '#lib/views/schema.ts'
import { HistorySchema, Id, WorkstreamSchema } from '#lib/workstreams/types.ts'
import { questionCategories } from '#universal/agentRequests.ts'
import { agentDocument, documentName } from './document.ts'
import { ProductList } from './productReview.ts'
import { WorkPolicy } from './workPolicy.ts'

// The only data the two installations exchange. No destination, paths, credentials, tools or callbacks.
const note = z.string().trim().min(1).max(4000)
const review = { id: Id, revision: z.string().regex(/^[a-f0-9]{64}$/) }
const assign = z.strictObject({
  action: z.literal('assign'),
  // A transport retry must find the same project even if the response was lost.
  requestId: z.uuid(),
  title: z
    .string()
    .trim()
    .min(1)
    .max(160)
    .regex(/^[^\r\n]+$/),
  brief: z.string().trim().min(1).max(12000),
  due: WorkstreamSchema.shape.due,
})
const revise = z.strictObject({
  action: z.literal('revise'),
  ...review,
  feedback: note,
  viewAnswer: z.literal(true).optional(),
})
const steer = z.strictObject({
  action: z.literal('steer'),
  app: AppSlug.optional(),
  item: ItemDecision.optional(),
  ...review,
  feedback: note,
  viewAnswer: z.literal(true).optional(),
})

// Attachments enter the guest through the checked chat channel. A recovered handoff
// can create or revise work. It cannot grant approval.
const attachment = { document: agentDocument.optional() }
export const ChatHandoff = z.discriminatedUnion('action', [assign.extend(attachment), revise.extend(attachment), steer])
export type ChatHandoff = z.infer<typeof ChatHandoff>

export const AssignmentCommand = z.discriminatedUnion('action', [
  assign,
  revise,
  z.strictObject({ action: z.literal('approveApproach'), ...review }),
  z.strictObject({ action: z.literal('dismiss'), ...review }),
  z.strictObject({
    action: z.literal('choose'),
    ...review,
    index: z.number().int().min(0).max(999),
    choice: z.enum(['pass', 'research']),
  }),
  z.strictObject({ action: z.literal('approve'), ...review }),
  z.strictObject({ action: z.literal('cancel'), ...review }),
  z.strictObject({ action: z.literal('pause'), ...review }),
  z.strictObject({ action: z.literal('resume'), ...review }),
  z.strictObject({ action: z.literal('retry'), ...review }),
])
export type AssignmentCommand = z.infer<typeof AssignmentCommand>

const AssignmentTodo = z.strictObject({
  title: z.string().max(240),
  done: z.boolean(),
  blockedBy: z.string().max(160).optional(),
})

const DailyLimit = z.object({
  source: z.enum(['agent', 'assignment']).optional(),
  revision: review.revision,
  used: z.number().int().nonnegative(),
  limit: z.number().int().positive().max(96),
  resetOn: z.string().regex(/^\d{4}-\d\d-\d\d$/),
})
export type DailyLimit = z.infer<typeof DailyLimit>
const Summary = z.strictObject({
  ...review,
  title: z.string().max(200),
  due: WorkstreamSchema.shape.due,
  status: z.enum([
    'queued',
    'working',
    'waiting',
    'review',
    'withdrawn',
    'completed',
    'approved',
    'canceled',
    'paused',
    'failed',
  ]),
  summary: z.string().max(2400),
  /** UTC minute of the open request, independent of later assignment edits. */
  requestAtUTC: z.string().max(40).optional(),
  dailyLimit: DailyLimit.optional(),
  canResume: z.boolean().optional(),
  feedbackStatus: z
    .strictObject({
      status: z.enum(['saved', 'working', 'received']),
      direction: HistorySchema.shape.feedback,
    })
    .optional(),
  scheduleNote: z.string().max(400).optional(),
  resumeAt: z
    .string()
    .regex(/^\d{4}-\d\d-\d\d \d\d:\d\d$/)
    .optional(),
  awaitingGoAhead: z.boolean().optional(),
  hasOpenInvitation: z.boolean().optional(),
  invitationRevision: review.revision.optional(),
  apps: z
    .array(
      z.strictObject({
        slug: AppSlug,
        title: z.string().min(1).max(120),
        revision: review.revision,
        updatedAt: z.string().max(40),
      }),
    )
    .max(60)
    .optional(),
  investigation: z.boolean().optional(),
  hasView: z.boolean().optional(),
  requestApp: RequestApp.optional(),
  requestCategory: z.enum([...questionCategories, 'approval', 'improvement']).optional(),
  openQuestion: z.string().max(1000).optional(),
  waitingForAction: z.boolean().optional(),
  // Approval references on individual to-dos while independent work remains.
  continuingActions: z.array(z.string().max(160)).max(32).optional(),
})
export type AssignmentSummary = z.infer<typeof Summary>
const Details = Summary.extend({
  brief: z.string().max(12000),
  feedback: z.string().max(24000),
  draft: z.string().max(24000),
  // Active feedback is bound to the owner’s instructions. Only draft decisions use the full review revision.
  steeringRevision: review.revision.optional(),
  acceptsViewAnswer: z.literal(true).optional(),
  preview: AssignmentPreview.optional(),
  view: AssignmentView.optional(),
  products: ProductList.optional(),
  policy: WorkPolicy.optional(),
  invitations: z.array(z.strictObject({ revision: review.revision, summary: z.string().max(160) })).optional(),
  choices: z
    .array(z.strictObject({ index: z.number().int().nonnegative(), choice: z.enum(['pass', 'research']) }))
    .optional(),
  todos: z.array(AssignmentTodo).max(32).optional(),
  attemptCount: z.number().int().nonnegative().max(10000).optional(),
  runStartedAt: z.string().max(40).optional(),
  verificationReasons: z.array(z.string().max(1000)).max(20).optional(),
})
export type AssignmentDetails = z.infer<typeof Details>
export const RequestRecord = z.strictObject({
  work: Id,
  title: z.string().max(240),
  outcome: z.enum(['resolved', 'withdrawn', 'revised', 'consolidated']),
  reason: z.string().max(400),
  at: z.number().int().min(0).max(8640000000000000),
})
export type RequestRecord = z.infer<typeof RequestRecord>
export const AssignmentReport = z.strictObject({
  protocol: z.literal(1),
  agent: z.string().max(40),
  items: z.array(Summary).max(100),
  requestHistory: z.array(RequestRecord).max(50).optional(),
  selected: Details.optional(),
  initiative: z.string().max(800).optional(),
  heartbeat: z
    .string()
    .regex(/^[a-z0-9][a-z0-9-]{0,95}$/)
    .optional(),
})
export type AssignmentReport = z.infer<typeof AssignmentReport>

// The owner can share one document and, when replying, the work version they saw.
// A model cannot supply an assignment identifier or any of the owner's review commands.
export const AgentMessage = z.strictObject({
  // Replay only item receipts already persisted by older Sky versions.
  app: z.strictObject({ slug: AppSlug, revision: review.revision, item: ItemDecision, workId: Id }).optional(),
  requestId: z.uuid(),
  text: z.string().trim().min(1).max(12000),
  document: agentDocument.optional(),
  replyTo: z.strictObject(review).optional(),
  asFeedback: z.literal(true).optional(),
  viewAnswer: z.literal(true).optional(),
})
export type AgentMessage = z.infer<typeof AgentMessage>

export const AgentTurn = z.strictObject({
  requestId: z.uuid(),
  at: z.string().max(40),
  text: AgentMessage.shape.text,
  reply: z.string().trim().min(1).max(6000),
  documentName: documentName.optional(),
  workId: Id.optional(),
  image: z
    .strictObject({ title: z.string().trim().min(1).max(160), status: z.enum(['creating', 'ready', 'failed']) })
    .optional(),
  view: AssignmentView.optional(),
  savedApp: z.strictObject({ slug: z.string().max(64), title: z.string().max(120) }).optional(),
  question: z.string().max(2400).optional(),
})
export type AgentTurn = z.infer<typeof AgentTurn>
export const AgentChat = AssignmentReport.extend({
  acceptsDocuments: z.boolean().optional(),
  turns: z.array(AgentTurn).max(20),
  before: z.uuid().optional(),
  latestImage: z.strictObject({ requestId: z.uuid(), title: AgentTurn.shape.image.unwrap().shape.title }).optional(),
})
export type AgentChat = z.infer<typeof AgentChat>
