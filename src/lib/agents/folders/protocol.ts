import { z } from 'zod'

const mode = z.enum(['allow', 'review', 'off'])
export const folderAccess = z.strictObject({
  read: z.boolean(),
  create: mode,
  mkdir: mode,
  move: mode,
  modify: mode,
  trash: mode,
  subfolders: z.boolean(),
  future: z.boolean(),
})
export type FolderAccess = z.infer<typeof folderAccess>
export const readOnly: FolderAccess = {
  read: true,
  create: 'off',
  mkdir: 'off',
  move: 'off',
  modify: 'off',
  trash: 'off',
  subfolders: false,
  future: false,
}
export const folderLabels = {
  read: 'Read files',
  create: 'Create text files',
  mkdir: 'Create subfolders',
  move: 'Move or rename',
  modify: 'Edit text files',
  trash: 'Move to Trash',
} as const

const label = z
  .string()
  .trim()
  .min(1)
  .max(100)
  .regex(/^[^\p{C}]+$/u)
const count = z.number().int().nonnegative()
const summary = z.strictObject({ files: count, bytes: count, types: z.array(z.string().max(24)).max(8) })
const preview = z.strictObject({ top: summary, all: summary })
const selection = z.strictObject({ id: z.uuid(), name: label, access: folderAccess, preview })
export const selections = z.array(selection).max(16)
export type Selection = z.infer<typeof selection>
export type LinkedFolder = Selection & { version: string; suspended: boolean; location: string }
export type Resource = Pick<Selection, 'id' | 'name' | 'access'>
export type Entry = { path: string; kind: 'folder' | 'file'; version: string; bytes: number }

const base = { registration: z.string().min(1).max(128) }
const existing = { ...base, id: z.uuid(), version: z.uuid() }
export const folderCommand = z.discriminatedUnion('action', [
  z.strictObject({ ...base, action: z.literal('link'), selection }),
  z.strictObject({ ...existing, action: z.literal('edit'), name: label, access: folderAccess }),
  z.strictObject({ ...existing, action: z.literal('suspend'), suspended: z.boolean() }),
  z.strictObject({ ...existing, action: z.literal('revoke') }),
])
export type FolderCommand = z.infer<typeof folderCommand>

// Guest paths are exact relative names. Never normalize an invalid component into a valid path.
export function validName(value: string) {
  return !!value && !value.startsWith('.') && !/[/\\:\p{C}\p{Zl}\p{Zp}]/u.test(value) && value.trim() === value
}
