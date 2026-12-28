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
  .refine((value) => !/\p{C}/u.test(value))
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
export function photoPath(path: string) {
  return (
    path.length <= 1024 &&
    /\.(?:jpe?g|png|gif|webp|avif|heic|heif|tiff?)$/i.test(path) &&
    path.split('/').every(validName)
  )
}
const relative = z
  .string()
  .min(1)
  .max(1024)
  .refine((value) => value.split('/').every(validName))
const folder = z.uuid()
const file = { folder, path: relative, version: z.string().regex(/^[a-f0-9]{32}$/) }
const content = z
  .string()
  .max(240_000)
  .refine((value) => !value.includes('\0'))
export const folderChange = z.discriminatedUnion('op', [
  z.strictObject({ op: z.literal('folder.create'), folder, path: relative, content }),
  z.strictObject({ op: z.literal('folder.mkdir'), folder, path: relative }),
  z.strictObject({ op: z.literal('folder.move'), ...file, destination: relative }),
  z.strictObject({ op: z.literal('folder.modify'), ...file, content }),
  z.strictObject({ op: z.literal('folder.trash'), ...file }),
  z.strictObject({
    op: z.literal('folder.request'),
    folder,
    permission: z.enum(['read', 'create', 'mkdir', 'move', 'modify', 'trash']),
    reason: z
      .string()
      .trim()
      .min(1)
      .max(400)
      .refine((value) => !/\p{C}/u.test(value)),
  }),
])
export const folderAction = z.discriminatedUnion('op', [
  z.strictObject({ op: z.literal('folders'), changes: z.union([z.literal(true), z.literal('links')]).optional() }),
  z.strictObject({ op: z.literal('folder.list'), folder, query: label.optional(), after: relative.optional() }),
  z.strictObject({ op: z.literal('folder.read'), ...file }),
  ...folderChange.options,
])
export type FolderAction = z.infer<typeof folderAction>
export type FolderChange = z.infer<typeof folderChange>

export function describeChange(change: FolderChange) {
  switch (change.op) {
    case 'folder.create':
      return 'Create “' + change.path + '”'
    case 'folder.mkdir':
      return 'Create folder “' + change.path + '”'
    case 'folder.move':
      return 'Move “' + change.path + '” to “' + change.destination + '”'
    case 'folder.modify':
      return 'Replace the contents of “' + change.path + '”'
    case 'folder.trash':
      return 'Move “' + change.path + '” to Trash'
    case 'folder.request':
      return change.permission === 'read'
        ? 'Allow reading files until you change access'
        : 'Allow requests to ' +
            folderLabels[change.permission].replace(/^./, (letter) => letter.toLowerCase()) +
            ' with approval each time'
  }
}

export function changeDetails(change: FolderChange) {
  if (change.op === 'folder.request') return change.reason
  if ('content' in change) return change.content || '(empty file)'
  return 'Only this action will be approved.'
}
