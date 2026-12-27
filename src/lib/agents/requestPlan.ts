import { z } from 'zod'
import { questionCategories } from '#universal/agentRequests.ts'

export const requestPlan = z.strictObject({
  reviews: z
    .array(
      z.strictObject({
        id: z.string().min(1).max(80),
        category: z.enum(questionCategories),
        action: z.enum(['keep', 'revise', 'resolve', 'withdraw', 'consolidate']),
        reason: z.string().trim().min(1).max(500),
        question: z.string().trim().min(1).max(1000).optional(),
        source: z.string().min(1).max(80).optional(),
        quote: z.string().trim().min(1).max(500).optional(),
        into: z.string().min(1).max(80).optional(),
      }),
    )
    .max(16),
})
export type RequestReview = z.infer<typeof requestPlan>['reviews'][number]
