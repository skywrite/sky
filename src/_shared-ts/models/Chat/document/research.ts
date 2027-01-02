import { z } from 'zod'

/** One call's inputs to the merge. The tool result and model history carry only the merged findings. */
export const ResearchRunLogSchema = z.object({
  turn: z.number().int().positive(),
  callId: z.string().optional(),
  question: z.string(),
  purpose: z.string().optional(),
  reports: z.array(
    z.object({
      part: z.string(),
      status: z.enum(['complete', 'out of room', 'cut short', 'stopped', 'failed']),
      /** A failed part carries its error message. */
      text: z.string(),
    }),
  ),
})

export type ResearchRunLog = z.infer<typeof ResearchRunLogSchema>
export type ResearchReport = ResearchRunLog['reports'][number]
