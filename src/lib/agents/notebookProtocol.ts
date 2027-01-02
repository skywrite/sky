import { z } from 'zod'

/** Host-defined projection. A guest supplies no notebook path, identity or access flags. */
export const ownerFiles = { about: 'me/about.md', soul: 'me/soul.md' } as const
export const notebookSharing = z.strictObject({
  about: z.boolean(),
  soul: z.boolean(),
  version: z.number().int().nonnegative(),
})
export type NotebookSharing = z.infer<typeof notebookSharing>
export const defaultSharing: NotebookSharing = { about: true, soul: true, version: 0 }

const entry = z.discriminatedUnion('status', [
  z.strictObject({ status: z.literal('available'), content: z.string() }),
  z.strictObject({ status: z.enum(['revoked', 'missing', 'unavailable']) }),
])
// Grants have names in Settings. The scoped document readers share a single path namespace.
export const notebookView = z.strictObject({ [ownerFiles.about]: entry, [ownerFiles.soul]: entry })
export type NotebookView = z.infer<typeof notebookView>
