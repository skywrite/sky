import { z } from 'zod'

export const documentBytes = 8 * 1024 * 1024
export const documentCharacters = 60_000
export const documentExtensions = ['.pdf', '.docx', '.txt', '.md']
export const documentName = z
  .string()
  .trim()
  .min(1)
  .max(200)
  .regex(/^[^/\\\p{Cc}\u202a-\u202e\u2066-\u2069]+$/u)
  .refine((name) => documentExtensions.some((ext) => name.toLowerCase().endsWith(ext)))

// Only the reviewed text and display name can cross the VM boundary. A name is never resolved as a path.
export const agentDocument = z.strictObject({
  name: documentName,
  text: z
    .string()
    .trim()
    .min(1)
    .max(documentCharacters)
    .refine((text) => !text.includes('\0')),
})
export type AgentDocument = z.infer<typeof agentDocument>
