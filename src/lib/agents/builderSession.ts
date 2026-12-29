import { z } from 'zod'
import { selections } from './folders/protocol.ts'
import { interviewReply, maxExchanges, savedSubject } from './interview.ts'
import { planSchema } from './resources.ts'
import type { AgentBrief } from './types.ts'

// The owner can stop halfway through an edit. A saved draft confers no access and is
// validated independently of the stricter creation request and model input.
export const sessionId = z.string().regex(/^\d{4}-\d{2}-\d{2}_\d{6}_Agent-Setup(?:-\d{1,9})?$/)
export const sessionRef = z.strictObject({ id: sessionId, revision: z.number().int().positive() })
export type SessionRef = z.infer<typeof sessionRef>
const step = z.union([z.enum(['outcome', 'interview', 'folder', 'review']), z.number().int().min(0).max(maxExchanges)])
export type Step = z.infer<typeof step>
const turn = z.strictObject({
  reply: interviewReply,
  selected: z.array(z.string().max(160)).max(4),
  text: z.string().max(8000),
  trace: z
    .strictObject({
      model: z.string().max(256),
      effort: z.string().max(32).nullable(),
      prompt: z.string().max(64),
      time: z.string().max(64),
      attempts: z.number().int().positive(),
    })
    .optional(),
})
export type Turn = z.infer<typeof turn>
const field = z.string().max(16000)
const draft = z.strictObject({
  outcome: z.string().max(8000),
  turns: z.array(turn).max(maxExchanges + 1),
  edits: z
    .strictObject({
      name: field,
      role: field,
      outcome: field,
      responsibilities: field,
      approach: field,
      success: field,
      personality: field,
    })
    .partial(),
  plan: planSchema.optional(),
  harness: z.enum(['pi', 'codex']).optional(),
  codexModel: z.string().min(1).max(160).optional(),
  codingModel: z.string().max(160).optional(),
  useForReasoning: z.boolean().optional(),
  portrait: z.boolean(),
  // The image stays with the revision that uploaded it, even when subsequent edits reuse it.
  photoRevision: sessionRef.shape.revision.optional(),
  identity: z
    .strictObject({
      name: z.string().max(40),
      appearance: z.string().max(160),
      // Only generated descriptions have a subject. An owner's edit stands on its own.
      subject: savedSubject.optional(),
      placeholder: z.boolean().optional(),
      previous: z.array(z.string().max(40)).max(64),
    })
    .optional(),
  folders: selections.optional(),
  folderDeferred: z.boolean().optional(),
  selection: z.strictObject({
    ids: z.array(z.string().max(512)).max(512),
    mode: z.enum(['snapshot', 'review', 'live']),
    recordings: z.boolean(),
  }),
  requests: z.string().max(32),
  openRouterPrice: z.string().max(32).optional(),
  images: z.string().max(32),
  shared: z.boolean(),
  suggest: z.boolean(),
  checkFirst: z.boolean(),
  finalReview: z.boolean().optional(),
  automaticPurchases: z.boolean().optional(),
  monitorFolders: z.boolean().optional(),
})
export type Draft = z.infer<typeof draft>
export const snapshot = z.strictObject({
  data: draft,
  step,
  failure: z.strictObject({ message: z.string().max(1024), finish: z.boolean() }).optional(),
})
export type Snapshot = z.infer<typeof snapshot>
export type BuilderSession = Snapshot & SessionRef & { updated: string; created?: AgentBrief }
export type SessionSummary = SessionRef & { title: string; updated: string; created?: string; step: Step }
