import { z } from 'zod'

// Read historical item feedback and deliver outstanding receipts from older versions.
const label = z
  .string()
  .trim()
  .min(1)
  .regex(/^[^\p{Cc}\p{Cf}]+$/u)
export const AppDecision = z.strictObject({
  id: z
    .string()
    .regex(/^[\w.-]{1,128}$/)
    .refine((id) => !Object.hasOwn(Object.prototype, id)),
  title: label.max(240),
  value: label.max(64).nullable(),
  requestId: z.uuid(),
  revision: z.string().regex(/^[a-f0-9]{64}$/),
})
export type AppDecision = z.infer<typeof AppDecision>

export const ItemDecision = AppDecision.pick({ id: true, title: true, value: true })
export function decisionText({ id, title, value }: z.infer<typeof ItemDecision>) {
  return JSON.stringify({ item: id, title, choice: value, action: value === null ? 'undo' : 'select' })
}
