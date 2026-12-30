import { z } from 'zod'
import { photoPath } from '#lib/agents/folders/protocol.ts'
import { AssetFilename } from './themeTypes.ts'

export const VIEW_MAX_CODE_CHARS = 32_000
export const VIEW_MAX_DATA_CHARS = 64_000
export const VIEW_MAX_PHOTOS = 24
export const VIEW_MAX_COMPILED_BYTES = 128_000

export const AppSlug = z
  .string()
  .regex(/^[a-z0-9][a-z0-9-]{0,63}$/, 'Use lowercase letters, numbers, and hyphens (1-64 chars).')
  .refine((slug) => slug !== '_api' && slug !== 'new', 'Reserved app slug.')

// Navigation only. The guest interprets focus as a record or screen, never a URL or authority.
export const RequestApp = z.strictObject({
  slug: AppSlug,
  focus: z
    .string()
    .regex(/^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,119}$/)
    .optional(),
})
export type RequestApp = z.infer<typeof RequestApp>

export const PhotoId = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/)
const photoId = PhotoId

export const AppMediaMime = z.enum(['image/png', 'image/jpeg', 'image/webp', 'image/svg+xml'])
export type AppMediaMime = z.infer<typeof AppMediaMime>

export const AppMediaAsset = z.strictObject({
  id: photoId,
  filename: AssetFilename,
  mime: AppMediaMime,
  alt: z.string().trim().max(200).optional(),
})
export type AppMediaAsset = z.infer<typeof AppMediaAsset>

/** Lightweight host-managed inline image reference (resolved from `<filesDir>/_inline/` on compile). */
export const InlineMediaRef = z.strictObject({
  id: photoId,
  filename: AssetFilename,
  mime: AppMediaMime,
  alt: z.string().trim().max(200).optional(),
})
export type InlineMediaRef = z.infer<typeof InlineMediaRef>

function isValidJson(text: string): boolean {
  try {
    JSON.parse(text)
    return true
  } catch {
    return false
  }
}

export const ViewPhotoRef = z.strictObject({
  id: photoId,
  folder: z.string().trim().min(1).max(200),
  path: z.string().refine(photoPath, 'Use a relative image path inside the linked folder.'),
  alt: z.string().trim().max(200).optional(),
})
export type ViewPhotoRef = z.infer<typeof ViewPhotoRef>

export const WorkspacePhotoRef = ViewPhotoRef.omit({ folder: true }).extend({
  path: z
    .string()
    .refine(
      (path) => photoPath(path) && /\.(?:jpe?g|png|webp)$/i.test(path),
      'Use a JPEG, PNG or WebP path relative to this assignment’s workspace.',
    ),
  version: z
    .string()
    .regex(/^[a-f0-9]{64}$/)
    .optional()
    .describe('Leave out. Sky pins the image when publishing.'),
})
export type WorkspacePhotoRef = z.infer<typeof WorkspacePhotoRef>
export const workspacePhotos = z.array(WorkspacePhotoRef).max(VIEW_MAX_PHOTOS).optional()

export function distinctPhotos({
  photos = [],
  workspacePhotos = [],
  media = [],
}: {
  photos?: ViewPhotoRef[]
  workspacePhotos?: WorkspacePhotoRef[]
  media?: AppMediaAsset[]
}) {
  const refs = [...photos, ...workspacePhotos, ...media]
  return refs.length <= VIEW_MAX_PHOTOS && new Set(refs.map((ref) => ref.id)).size === refs.length
}
export const photoRule = 'Use distinct photo IDs and at most 24 photos across linked folders, workspace, and media.'

/**
 * Bounded, untrusted interactive React view attached to an agent assignment or progress update.
 *
 * Host Sky compiles `code` in memory against a strict import allowlist (`react` and `@sky/view`)
 * and mounts it inside an opaque-origin sandboxed iframe with `connect-src 'none'`.
 */
export const AssignmentView = z
  .strictObject({
    title: z.string().trim().min(1).max(160).optional(),
    code: z.string().trim().min(1).max(VIEW_MAX_CODE_CHARS),
    data: z.string().max(VIEW_MAX_DATA_CHARS).refine(isValidJson, 'View data must be valid JSON.').optional(),
    photos: z.array(ViewPhotoRef).max(VIEW_MAX_PHOTOS).optional(),
    workspacePhotos,
  })
  .refine(distinctPhotos, photoRule)
export type AssignmentView = z.infer<typeof AssignmentView>

export const ViewInspectorDetail = z.strictObject({
  title: z.string().trim().min(1).max(160),
  value: z.string().trim().min(1).max(120),
  summary: z.string().trim().max(600).optional(),
  formula: z.string().trim().max(600).optional(),
  source: z.string().trim().max(240).optional(),
  checkedAt: z.string().trim().max(120).optional(),
  diff: z
    .strictObject({
      label: z.string().trim().min(1).max(160),
      before: z.string().trim().max(120),
      after: z.string().trim().max(120),
      note: z.string().trim().max(300).optional(),
    })
    .optional(),
})
export type ViewInspectorDetail = z.infer<typeof ViewInspectorDetail>

export const ViewDraftAnswer = z.strictObject({
  /** Short button label shown on Sky's trusted host confirm button (e.g. "Send 4 choices"). */
  label: z.string().trim().min(1).max(80).optional(),
  /** Plain-text answer sent back to the agent when the owner clicks Sky's host confirm button. */
  text: z.string().trim().min(1).max(4000),
  /** Optional readiness flag; when false, the host button remains disabled while the owner completes choices. */
  ready: z.boolean().optional(),
})
export type ViewDraftAnswer = z.infer<typeof ViewDraftAnswer>
