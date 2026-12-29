import { join } from 'node:path'
import * as config from '#config'
import { createAssignmentStore } from '#lib/agents/work/runtime.ts'
import type { AssignmentStore } from '#lib/agents/work/store.ts'
import { hash } from '#lib/outbox/files.ts'
import { workstreamNow } from '#lib/workstreams/store.ts'
import type { WorkstreamRecord } from '#lib/workstreams/types.ts'
import { agentIdentity, readSkyConfigFile } from '#shared/config/loader.ts'
import { readHeartbeat } from './heartbeat.ts'
import { managedGuest } from './managedGuest.ts'
import { probeGuestResource } from './recovery.ts'
import { hasReviewQuestions, reviewAgentRequests, type ReviewResult } from './requestReview.ts'
import { assignmentWorker, guestJob } from './worker.ts'

type Wake = { stateDir: string; scope: string }

export interface RequestReviewJobs {
  start: (records: WorkstreamRecord[]) => Promise<unknown>
  warning: () => Promise<string | undefined>
}

async function scope(local: typeof config) {
  const agent = agentIdentity(readSkyConfigFile(join(local.DIR_SKY_LOCAL, 'config.jsonc'))?.parsed.agent)
  const job = await readHeartbeat(local)
  if (agent && job?.status === 'active') return hash(JSON.stringify([agent.name, agent.role, job.revision]))
}

// Heartbeat and milestone notifications share one running job. The handoff carries no prompts,
// model output or stale work snapshots. Even an interrupted job can be rebuilt from the assignments.
export function requestReviewWorker(local: typeof config, store: AssignmentStore) {
  const worker = guestJob<Wake, ReviewResult>(local, 'request-review', import.meta.url)
  return {
    async start(records: WorkstreamRecord[]) {
      if (!(await hasReviewQuestions(store, records))) return
      const current = await scope(local)
      if (!current) return
      const job = await worker.start({ stateDir: store.stateDir, scope: current })
      if (job.status === 'failed') throw new Error('The question review worker did not start.')
      return job.id
    },
    wait: worker.wait,
    async warning() {
      const last = await worker.status()
      if (!last || last.status === 'running') return
      if (last.status === 'failed') {
        if (!(await hasReviewQuestions(store, await store.list()))) return
        return 'Question review stopped before finishing. The next active Heartbeat will resume from saved progress.'
      }
      if (!last.result?.failures.length) return
      // A later answer, edit or completed run makes an old failure irrelevant.
      const titles = new Map((await store.list()).map((work) => [work.revision, work.title]))
      const failures = last.result.failures.filter((issue) => titles.has(issue.revision))
      const first = failures[0]
      if (!first) return
      const title = titles.get(first.revision)!.slice(0, 120)
      const other = failures.length - 1
      const more = other ? ' ' + other + ' other ' + (other === 1 ? 'review' : 'reviews') + ' failed.' : ''
      return ('Sky couldn’t finish reviewing “' + title + '”. ' + first.reason + more).slice(0, 600)
    },
  }
}

export default async function runRequestReview(wake: Wake): Promise<ReviewResult> {
  const store = createAssignmentStore(config)
  if (store.stateDir !== wake.stateDir) throw new Error('The review workspace changed.')
  const active = async () => managedGuest() && (await scope(config)) === wake.scope
  if (!(await active())) return { queued: 0, failures: [] }
  return reviewAgentRequests(store, {
    active,
    probe: probeGuestResource,
    build: async () => (await import('#lib/upgrade/git.ts')).gitText(config.DIR_CODE, 'rev-parse', 'HEAD'),
    review: async (context, signal) => (await import('#lib/agents/work/ai.ts')).reviewRequests(context, signal),
    wakeAssignments: async () => {
      const job = await assignmentWorker(config).start(workstreamNow())
      if (job.status === 'failed') throw new Error('The assignment worker did not start.')
    },
  })
}
