import { z } from 'zod'
import { Id as DecisionId } from '#lib/workstreams/recordFields.ts'
import { PlainDateTime } from '#universal/dates/nbdt/mod.ts'

const Risk = z.enum(['low', 'medium', 'high'])

/** Stored in the external authority grant, never inferred from a model's answer or the activity brief. */
export const DecisionPolicySchema = z
  .object({
    mode: z.enum(['human', 'recommend', 'delegate']).default('human'),
    instruction: z.string().max(6000).default(''),
    activityTitle: z.string().optional(),
    options: z
      .array(
        z.object({
          id: DecisionId,
          label: z.string().min(1).max(1000),
          risk: Risk.default('low'),
          amount: z.number().finite().min(0).optional(),
          currency: z
            .string()
            .regex(/^[A-Z]{3}$/)
            .optional(),
        }),
      )
      .max(30)
      .default([]),
    maxRisk: Risk.default('low'),
    maxAmount: z.number().finite().min(0).optional(),
    currency: z
      .string()
      .regex(/^[A-Z]{3}$/)
      .optional(),
    requiredSourceIds: z.array(DecisionId).max(30).default([]),
    requiredStakeholderIds: z.array(DecisionId).max(30).default([]),
    requiredAssumptionIds: z.array(DecisionId).max(30).default([]),
    allowUnconfirmedAssumptions: z.boolean().default(false),
    minConfidence: z.number().min(0).max(1).default(0.9),
    expiresAt: z.string().optional(),
  })
  .superRefine((policy, context) => {
    if (new Set(policy.options.map((option) => option.id)).size !== policy.options.length)
      context.addIssue({
        code: 'custom',
        path: ['options'],
        message: 'Each permitted decision option needs a unique identity.',
      })
    if (policy.maxAmount !== undefined && !policy.currency)
      context.addIssue({ code: 'custom', path: ['currency'], message: 'A monetary threshold needs its currency.' })
    for (let index = 0; index < policy.options.length; index++) {
      if (policy.options[index].amount !== undefined && !policy.options[index].currency)
        context.addIssue({
          code: 'custom',
          path: ['options', index, 'currency'],
          message: 'A monetary option needs its currency.',
        })
    }
    if (policy.expiresAt) {
      try {
        new PlainDateTime(policy.expiresAt).normalize()
      } catch {
        context.addIssue({
          code: 'custom',
          path: ['expiresAt'],
          message: 'Use a valid UTC date and time for authority expiry.',
        })
      }
    }
  })
