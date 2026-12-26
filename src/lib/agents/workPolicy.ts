import { z } from 'zod'

// Preferences govern when to start or ask. They cannot confer access to any resource.
export const WorkPolicy = z.strictObject({
  version: z.literal(2),
  initiative: z.boolean(),
  checkFirst: z.boolean(),
  autoComplete: z.boolean(),
  automaticCheckout: z.boolean(),
  monitorFolders: z.boolean(),
})
export type WorkPolicy = z.infer<typeof WorkPolicy>

export const defaultWorkPolicy: WorkPolicy = {
  version: 2,
  initiative: true,
  checkFirst: false,
  autoComplete: true,
  automaticCheckout: false,
  monitorFolders: true,
}
