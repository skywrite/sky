import { z } from 'zod'
import { validatePublicHttpsUrl } from '#lib/money/urlGuard.ts'

const origin = z
  .string()
  .max(300)
  .refine((value) => validatePublicHttpsUrl(value)?.origin === value)

// Only origins and a fresh, document-bound public key can cross into Needs You.
// No page content, arbitrary prompts, selectors, browser control URLs or credentials.
export const target = z.strictObject({
  origin,
  field: z
    .strictObject({
      origin,
      publicKey: z.string().regex(/^[A-Za-z0-9+/]{392}$/),
      digits: z.number().int().min(4).max(10).optional(),
    })
    .optional(),
})
export const handoff = target.extend({ id: z.uuid(), at: z.number().int().positive() })
export type BrowserHandoff = z.infer<typeof handoff>

export const answer = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('stop') }),
  z.strictObject({ action: z.literal('check') }),
  z.strictObject({ action: z.literal('enter'), sealed: z.string().regex(/^[A-Za-z0-9+/]{342}==$/) }),
])
export const session = z.strictObject({ id: z.uuid(), token: z.uuid() })
export const contact = z.discriminatedUnion('op', [
  z.strictObject({ op: z.literal('open'), target }),
  session.extend({ op: z.literal('poll') }),
  session.extend({ op: z.literal('close'), delivered: z.boolean() }),
])
