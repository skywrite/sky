import { z } from 'zod'

// The sandbox can suggest controls. Only the host renders the item and exact value the owner sends.
const label = z
  .string()
  .trim()
  .min(1)
  .regex(/^[^\p{Cc}\p{Cf}]+$/u)
export const AppChoice = z.strictObject({
  id: z
    .string()
    .regex(/^[\w.-]{1,128}$/)
    .refine((id) => !Object.hasOwn(Object.prototype, id)),
  title: label.max(240),
  options: z
    .array(label.max(64))
    .min(1)
    .max(8)
    .refine((values) => new Set(values).size === values.length),
})
export type AppChoice = z.infer<typeof AppChoice>

export const AppDecision = AppChoice.pick({ id: true, title: true }).extend({
  value: label.max(64).nullable(),
  requestId: z.uuid(),
  revision: z.string().regex(/^[a-f0-9]{64}$/),
})
export type AppDecision = z.infer<typeof AppDecision>

export const ItemDecision = AppDecision.pick({ id: true, title: true, value: true })
export function decisionText({ id, title, value }: z.infer<typeof ItemDecision>) {
  return JSON.stringify({ item: id, title, choice: value, action: value === null ? 'undo' : 'select' })
}

export interface ChoiceState {
  choices: Record<string, string>
  pending: number
  last?: Pick<AppDecision, 'title' | 'id'>
  error?: string
}
