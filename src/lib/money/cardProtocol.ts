import { z } from 'zod'
import { RequestApp } from '#lib/views/schema.ts'
import { checkoutEmailSchema } from './types.ts'

// Guest API. No caller-selected agent, wallet, cap, decision, or display text.
export const cardTarget = RequestApp.required()
export const cardInput = cardTarget.extend({
  reference: z.string().regex(/^[A-Za-z0-9._:-]{1,128}$/),
  amountMinor: z.number().int().positive().max(100_000_000),
  currency: z.literal('USD').default('USD'),
  checkoutOrigin: z.string().max(255).optional(),
})
export const cardId = z.string().regex(/^[a-zA-Z0-9_-]{1,128}$/)
// Only checkout fields cross the private VM transport. Strip address-book metadata and delivery notes.
const requiredField = z.string().trim().min(1)
export const shippingDetails = z.object({
  recipientLine: requiredField,
  email: checkoutEmailSchema,
  line1: requiredField,
  line2: z.string().trim().optional(),
  locality: requiredField,
  region: z.string().trim().optional(),
  postalCode: requiredField,
  country: requiredField,
  phone: z.string().trim().optional(),
})
export type ShippingDetails = z.infer<typeof shippingDetails>
export const cardAction = z.discriminatedUnion('op', [
  z.strictObject({ op: z.literal('payments.shippingDetails'), checkoutOrigin: z.string().min(1).max(255) }),
  z.strictObject({ op: z.literal('payments.requestCard'), ...cardInput.shape }),
  z.strictObject({ op: z.literal('payments.status'), id: cardId }),
  z.strictObject({ op: z.literal('payments.cancel'), id: cardId }),
  z.strictObject({
    op: z.literal('payments.fill'),
    id: cardId,
    origin: z.string().max(255),
    amountMinor: z.number().int().positive(),
  }),
])
export type CardInput = z.infer<typeof cardInput>
export type CardAction = z.infer<typeof cardAction>
export type CardStatus =
  | 'pending'
  | 'issuing'
  | 'authorized'
  | 'released'
  | 'closing'
  | 'declined'
  | 'uncertain'
  | 'failed'
  | 'closed'
  | 'charged'
export function cardHoldsFunds({ status }: CardSummary) {
  return ['issuing', 'authorized', 'released', 'closing', 'uncertain'].includes(status)
}

export interface CardSummary {
  id: string
  focus: string
  amountMinor: number
  ceilingMinor: number
  status: CardStatus
}
export interface OwnerCard extends CardSummary {
  funding: string
  lastFour?: string
  checkoutOrigin?: string
  error?: string
}
export interface PaymentList {
  agent: string
  registration: string
  slug: string
  cards: OwnerCard[]
}
export const cardDecision = cardTarget.extend({
  id: cardId,
  action: z.enum(['authorize', 'decline']),
  amountMinor: z.number().int().positive(),
  ceilingMinor: z.number().int().positive(),
})
export type CardDecision = z.infer<typeof cardDecision>

// An iframe can identify what is currently visible. Only Sky's own controls can authorize it.
export const paymentFocus = z.strictObject({
  type: z.literal('sky.payment.focus'),
  id: cardId.nullable(),
  focus: cardTarget.shape.focus.nullable(),
})
