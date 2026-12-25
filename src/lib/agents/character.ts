import { z } from 'zod'
import { portraitSubject, proposal } from './interview.ts'

// Only the creative context from the edited brief goes to the identity model.
export const characterRequest = proposal.pick({ role: true, outcome: true }).extend({
  name: proposal.shape.name.optional(),
  personality: z.string().trim().min(1).max(4000),
  subject: portraitSubject,
  previous: z.array(z.string().max(40)).max(8),
})
export type CharacterRequest = z.infer<typeof characterRequest>

export const character = z.strictObject({
  name: z
    .string()
    .trim()
    .min(1)
    .max(40)
    .regex(/^[a-zA-Z]+(?:[ -][a-zA-Z]+)*$/),
  subject: z.enum(['man', 'woman']),
  description: z
    .string()
    .trim()
    .min(1)
    .max(150)
    .regex(/^[^\r\n]+$/),
})
export type Character = z.infer<typeof character>
