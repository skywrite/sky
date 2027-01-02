import { z } from 'zod'
import { PlainDate } from '#universal/dates/nbdt/mod.ts'

export const YmdSchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Write the date as YYYY-MM-DD.')
  .refine((value) => {
    try {
      return new PlainDate(value).ymd === value
    } catch {
      return false
    }
  }, 'That date is not on the calendar.')

/** The fields shared by Future's Add a goal form and Chat. */
export const GoalInput = z.object({
  title: z.string().trim().min(1, 'Say what the goal is.').max(160, 'Keep the goal to one line.'),
  category: z.enum(['Personal', 'Professional']),
  why: z.string().trim().max(20_000).optional(),
  due: YmdSchema.nullish(),
})
