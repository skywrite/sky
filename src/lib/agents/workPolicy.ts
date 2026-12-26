import { z } from 'zod'

// This limits how the agent uses its existing grants. It cannot confer access.
export const WorkPolicy = z.strictObject({
  version: z.literal(1),
  autonomous: z.boolean(),
  initiative: z.boolean(),
  checkFirst: z.boolean(),
  autoComplete: z.boolean(),
  automaticCheckout: z.boolean(),
  monitorFolders: z.boolean(),
})
export type WorkPolicy = z.infer<typeof WorkPolicy>
