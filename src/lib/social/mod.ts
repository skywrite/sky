import { randomUUID } from 'node:crypto'
import * as path from 'node:path'
import { readJson, writeJson } from '#lib/jobs/files.ts'
import { createProcessJob, type JobRecord } from '#lib/jobs/mod.ts'
import type { LinkedInImportHost } from '#lib/linkedin/types.ts'
import { ZonedDateTime } from '#universal/dates/nbdt/mod.ts'
import {
  SOCIAL_NETWORK_LABEL,
  socialImportFromLinkedIn,
  socialProfileUrl,
  type SocialDraft,
  type SocialImport,
  type SocialImportHost,
  type SocialImportPhase,
} from './types.ts'
import type { SocialWorkerInput } from './worker.ts'

/**
 * Unified social profile import host.
 *
 * LinkedIn continues to delegate untouched to `src/lib/linkedin`; X and Instagram
 * run through the shared browser task runtime in `src/lib/social/worker.ts`.
 */
export function createSocialHost(
  config: { DIR_STATE: string; DIR_BASE: string; DIR_CODE: string; DIR_USER_DATA: string },
  env: Record<string, string>,
  linkedIn: LinkedInImportHost,
): SocialImportHost {
  const dir = path.join(config.DIR_STATE, 'social')
  const jobs = createProcessJob<SocialWorkerInput, SocialDraft>({
    dir: path.join(dir, 'jobs'),
    module: new URL('./worker.ts', import.meta.url),
    env: { ...env, SKY_DIR: config.DIR_BASE, SKY_CODE_DIR: config.DIR_CODE, SKY_DATA_DIR: config.DIR_USER_DATA },
  })
  const dismissedFile = path.join(dir, 'dismissed.json')
  const latestFile = path.join(dir, 'latest.json')

  const view = async (job: JobRecord<SocialDraft, SocialWorkerInput>): Promise<SocialImport> => {
    const [progress, dismissed] = await Promise.all([
      readJson<{ stage: string; phase?: SocialImportPhase; startedAt?: number }>(job.input.progressFile),
      readJson<{ id: string }>(dismissedFile),
    ])
    const label = SOCIAL_NETWORK_LABEL[job.input.network]
    return {
      id: job.id,
      network: job.input.network,
      url: job.input.url,
      status: job.status,
      stage: progress?.stage ?? `Opening ${label}…`,
      phase: progress?.phase,
      elapsedSeconds:
        typeof progress?.startedAt === 'number'
          ? Math.max(0, Math.floor((ZonedDateTime.now().epochMilliseconds - progress.startedAt) / 1000))
          : undefined,
      ...(job.result ? { draft: job.result } : {}),
      ...(job.error ? { error: job.error } : {}),
      ...(dismissed?.id === job.id ? { dismissed: true } : {}),
    }
  }

  return {
    networks: { linkedin: true, x: true, instagram: true },
    async start(network, value) {
      const url = socialProfileUrl(network, value)
      if (network === 'linkedin') {
        const activeSocial = await jobs.status()
        if (activeSocial?.status === 'running') {
          throw new Error(
            `Another ${SOCIAL_NETWORK_LABEL[activeSocial.input.network]} profile is being imported. Finish or cancel that import first.`,
          )
        }
        const started = socialImportFromLinkedIn(await linkedIn.start(url))
        await writeJson(latestFile, { source: 'linkedin', id: started.id }).catch(() => {})
        return started
      }
      const activeLinkedIn = await linkedIn.status()
      if (activeLinkedIn?.status === 'running') {
        throw new Error('A LinkedIn profile is being imported. Finish or cancel that import first.')
      }
      const token = randomUUID()
      const job = await jobs.start({
        network,
        url,
        progressFile: path.join(dir, 'progress', `${token}.json`),
        cancelFile: path.join(dir, 'cancel', `${token}.json`),
      })
      if ((job.input.url !== url || job.input.network !== network) && job.status === 'running') {
        throw new Error(
          `Another ${SOCIAL_NETWORK_LABEL[job.input.network]} profile is being imported. Finish or cancel that import first.`,
        )
      }
      await writeJson(latestFile, { source: 'social', id: job.id }).catch(() => {})
      return view(job)
    },
    async status() {
      const [liRaw, socialRaw, latest] = await Promise.all([
        linkedIn.status(),
        jobs.status(),
        readJson<{ source: 'linkedin' | 'social'; id: string }>(latestFile),
      ])
      const li = liRaw ? socialImportFromLinkedIn(liRaw) : null
      const soc = socialRaw ? await view(socialRaw) : null
      if (li?.status === 'running') return li
      if (soc?.status === 'running') return soc
      if (latest?.source === 'social' && soc && soc.id === latest.id) return soc
      if (latest?.source === 'linkedin' && li && li.id === latest.id) return li
      return soc ?? li
    },
    async cancel(id) {
      const [li, soc] = await Promise.all([linkedIn.status(), jobs.status()])
      if (li?.id === id && li.status === 'running') await linkedIn.cancel(id)
      if (soc?.id === id && soc.status === 'running') await writeJson(soc.input.cancelFile, { cancelled: true })
    },
    async dismiss(id) {
      const [li, soc] = await Promise.all([linkedIn.status(), jobs.status()])
      if (li?.id === id) await linkedIn.dismiss(id)
      if (soc?.id === id) await writeJson(dismissedFile, { id })
    },
  }
}
