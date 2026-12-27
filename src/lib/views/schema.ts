import { z } from 'zod'
import { photoPath } from '#lib/agents/folders/protocol.ts'

export const VIEW_MAX_CODE_CHARS = 32_000
export const VIEW_MAX_DATA_CHARS = 64_000
export const VIEW_MAX_PHOTOS = 24
export const VIEW_MAX_COMPILED_BYTES = 128_000

const photoId = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/)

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

/**
 * Bounded, untrusted interactive React view attached to an agent assignment or progress update.
 *
 * Host Sky compiles `code` in memory against a strict import allowlist (`react` and `@sky/view`)
 * and mounts it inside an opaque-origin sandboxed iframe with `connect-src 'none'`.
 */
export const AssignmentView = z.strictObject({
  title: z.string().trim().min(1).max(160).optional(),
  code: z.string().trim().min(1).max(VIEW_MAX_CODE_CHARS),
  data: z.string().max(VIEW_MAX_DATA_CHARS).refine(isValidJson, 'View data must be valid JSON.').optional(),
  photos: z.array(ViewPhotoRef).max(VIEW_MAX_PHOTOS).optional(),
})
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
