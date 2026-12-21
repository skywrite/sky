import { z } from 'zod'
import { observation, type OpenWindow } from '../operator/contract.ts'
import type { ComputerRequest } from '../request.ts'

export const protocol = 3
const hash = z.string().regex(/^[a-f0-9]{64}$/)
const summary = z.string().min(1).max(500)
export const selection = z
  .object({
    app: summary,
    window: summary,
    answer: summary,
    configuration: summary.optional(),
    // A fingerprint binds the visible document to this task, without exposing its text.
    digest: hash.optional(),
    textDigest: hash.optional(),
    revision: summary.optional(),
    heading: z.enum(['revision', 'rev', 'version']).optional(),
  })
  .strict()
export type Selection = z.infer<typeof selection>
export const performed = z.object({ answer: summary, pdf: z.string().max(12_000_000).optional() }).strict()
export type Performed = z.infer<typeof performed>
export const response = z
  .object({
    version: z.literal(protocol),
    id: z.string(),
    step: z.number().int(),
    result: z.discriminatedUnion('kind', [
      z.object({ kind: z.literal('ready'), capabilities: z.array(z.string()) }),
      z.object({ kind: z.literal('selected'), selection }),
      z.object({ kind: z.literal('opened') }),
      z.object({ kind: z.literal('observation'), view: observation }),
      z.object({ kind: z.literal('prepared') }),
      z.object({ kind: z.literal('submitted') }),
      z.object({ kind: z.literal('stale') }),
      z.object({ kind: z.literal('verified'), performed }),
      z.object({ kind: z.literal('publish') }),
      z.object({ kind: z.literal('blocked'), message: summary }),
      z.object({ kind: z.literal('uncertain'), message: summary }),
    ]),
  })
  .strict()
export type NativeRequest = Pick<
  ComputerRequest,
  'action' | 'objective' | 'documentId' | 'revision' | 'app' | 'field' | 'output'
> & { inputDigest?: string; inputFile?: string }
export type LocalReview = { action: 'review'; objective: string; details: string }
export interface Session {
  selected: Selection
  perform: (attempt: string) => Promise<Performed>
  authorizePublication?: () => Promise<void>
  close: () => void
}
export interface NativeDriver {
  open?: OpenWindow
  select: (input: NativeRequest | LocalReview, signal: AbortSignal) => Promise<Session>
}
export class LocalBlock extends Error {}
