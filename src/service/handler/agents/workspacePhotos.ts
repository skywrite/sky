import * as path from 'node:path'
import { z } from 'zod'
import type { AssignmentDetails } from '#lib/agents/assignments.ts'
import type { AgentsHost } from '#lib/agents/host.ts'
import { terminalGuest } from '#lib/agents/terminal/mod.ts'
import { selfKey } from '#lib/agents/types.ts'
import { hash } from '#lib/outbox/files.ts'
import { AppSlug, createAppsStore } from '#lib/views/apps.ts'
import { VIEW_MAX_PHOTOS, WorkspacePhotoRef } from '#lib/views/schema.ts'
import { maxPreviewBytes, rasterPreview } from '#lib/views/workspacePhotos.ts'
import { canCommissionMission, draftActivity, isAssignment } from '#lib/workstreams/assignment.ts'
import { assignmentWorkspace } from '#lib/workstreams/assignmentWorkspace.ts'
import { Id } from '#lib/workstreams/types.ts'
import type { WorkstreamsRoutesOptions } from '../workstreams/mod.ts'
import { guestAssignments } from './assignments.ts'
import { readReport } from './bridge.ts'

const revision = z.string().regex(/^[a-f0-9]{64}$/)
const photoId = WorkspacePhotoRef.shape.id
const target = z.union([
  z.strictObject({ slug: AppSlug, revision }),
  z.strictObject({ id: Id, revision, photo: photoId.optional() }),
])
type Target = z.infer<typeof target>
const encodedLimit = 4 * Math.ceil(maxPreviewBytes / 3)
const report = z.strictObject({
  protocol: z.literal(1),
  agent: z.string().max(80),
  revision,
  photos: z.array(z.strictObject({ id: photoId, jpeg: z.base64().max(encodedLimit) })).max(VIEW_MAX_PHOTOS),
})

export function publishedView(selected: AssignmentDetails, version: string) {
  if (selected.steeringRevision === version && selected.preview?.view) return selected.preview.view
  if (selected.revision === version) return selected.view
}

/** The caller names a publication, never a file. Resolve the path and access again inside the VM. */
export async function guestWorkspacePhotos(
  projects: WorkstreamsRoutesOptions,
  agent: string,
  query: Record<string, string>,
) {
  const parsed = target.safeParse(query)
  const { store } = projects
  if (!parsed.success || !terminalGuest() || !store.agentConfigFile) return
  const request = parsed.data
  let id: string
  let refs: WorkspacePhotoRef[] | undefined
  if ('slug' in request) {
    const app = await createAppsStore(path.join(store.stateDir, 'apps')).get(request.slug)
    if (!app?.work || app.ownerKey !== agent || app.source !== 'agent' || app.revision !== request.revision) return
    id = app.work.id
    refs = app.work.workspacePhotos
  } else {
    id = request.id
    const selected = await guestAssignments(projects).details(id, request.revision)
    if (!selected) return
    refs = publishedView(selected, request.revision)?.workspacePhotos
    if (request.photo) refs = refs?.filter((ref) => ref.id === request.photo)
  }
  if (!refs?.length) return
  const work = await store.get(id)
  if (
    !work ||
    !isAssignment(work) ||
    work.state === 'canceled' ||
    work.assignment.initiativeSource === 'health' ||
    work.assignment.awaitingGoAhead ||
    !canCommissionMission(work)
  )
    return
  const grant = await store.getGrant(id)
  if (grant.mode === 'off' || !grant.actionPolicies[draftActivity]) return
  const workspace = assignmentWorkspace(path.dirname(store.agentConfigFile), id, work.assignment.requestHash)
  const photos: z.infer<typeof report>['photos'] = []
  for (const ref of refs) {
    if (!ref.version) continue
    const bytes = await workspace.photo(ref.path)
    if (!bytes || hash(bytes) !== ref.version) continue
    const jpeg = await rasterPreview(bytes)
    if (jpeg) photos.push({ id: ref.id, jpeg: jpeg.toString('base64') })
  }
  return { protocol: 1, agent, revision: request.revision, photos }
}

export async function workspacePreviews(
  host: AgentsHost,
  key: string,
  request: Target,
  refs?: WorkspacePhotoRef[],
  registration?: string,
) {
  const photos: Record<string, { src: string; alt?: string }> = {}
  if (!refs?.length) return photos
  // A missing image or an older VM must not hide the rest of the review.
  try {
    const port = await host.assignmentPort(key, registration)
    const response = await fetch(
      'http://127.0.0.1:' + port + '/agents/_api/' + selfKey + '/workspace-photos?' + new URLSearchParams(request),
      {
        redirect: 'error',
        signal: AbortSignal.timeout(15000),
      },
    )
    if (!response.ok) return photos
    const result = await readReport(response, key, report, refs.length * (encodedLimit + 128) + 512)
    if (result.revision !== request.revision) return photos
    for (const entry of result.photos) {
      const ref = refs.find((ref) => ref.id === entry.id)
      if (!ref?.version || Object.hasOwn(photos, entry.id) || !entry.jpeg.startsWith('/9j/')) continue
      const jpeg = await rasterPreview(Buffer.from(entry.jpeg, 'base64'))
      if (jpeg) photos[entry.id] = { src: 'data:image/jpeg;base64,' + jpeg.toString('base64'), alt: ref.alt }
    }
  } catch {
    return photos
  }
  return photos
}
