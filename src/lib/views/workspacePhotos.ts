import { hash } from '#lib/outbox/files.ts'
import type { AssignmentWorkspace } from '#lib/workstreams/assignmentWorkspace.ts'
import type { WorkspacePhotoRef } from './schema.ts'

export const maxPreviewBytes = 512 * 1024

/** Accept raster bytes only. Never send the original file or its metadata across the VM boundary. */
export async function rasterPreview(bytes: Buffer) {
  const signature = bytes.toString('hex', 0, 8)
  if (
    !signature.startsWith('ffd8ff') &&
    signature !== '89504e470d0a1a0a' &&
    !(signature.startsWith('52494646') && bytes.toString('ascii', 8, 12) === 'WEBP')
  )
    return
  try {
    const { default: sharp } = await import('sharp')
    const image = sharp(bytes, { limitInputPixels: 40_000_000 })
      .autoOrient()
      .resize(960, 960, { fit: 'inside', withoutEnlargement: true })
    const jpeg = await image.jpeg({ quality: 82 }).toBuffer()
    if (jpeg.length <= maxPreviewBytes) return jpeg
  } catch {
    return
  }
}

/** Replace any model-provided version with a digest of the exact file validated at publication. */
export async function pinWorkspacePhotos(refs?: WorkspacePhotoRef[], workspace?: Pick<AssignmentWorkspace, 'photo'>) {
  if (!refs?.length) return
  if (!workspace) return 'Workspace photos require an assignment with a private workspace.'
  for (const ref of refs) {
    const bytes = await workspace.photo(ref.path)
    if (!bytes || !(await rasterPreview(bytes))) {
      return `Cannot publish photo "${ref.id}". Check the workspace path and use a smaller JPEG, PNG or WebP file.`
    }
    ref.version = hash(bytes)
  }
}
