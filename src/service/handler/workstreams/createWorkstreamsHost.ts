import { stat } from 'node:fs/promises'
import type * as Config from '#config'
import { readOptional } from '#lib/jobs/files.ts'
import { draftWorkstream } from '#lib/workstreams/ai.ts'
import { captureWorkstream } from '#lib/workstreams/capture.ts'
import { loadCaptureContext } from '#lib/workstreams/captureContext.ts'
import { planWorkstreamDay } from '#lib/workstreams/day.ts'
import { workstreamIdentityTime } from '#lib/workstreams/identities.ts'
import { syncNotebookProjects } from '#lib/workstreams/notebookProjects.ts'
import { createWorkstreamStore } from '#lib/workstreams/runtime.ts'
import { workstreamNow } from '#lib/workstreams/store.ts'
import { WorkstreamError } from '#lib/workstreams/types.ts'
import { fetchNowSync } from '#shared/nbfs/mod.ts'
import { PlainDate, PlainDateTime } from '#universal/dates/nbdt/mod.ts'
import type { WorkstreamsRoutesOptions } from './mod.ts'
import { gatherProjectChat } from './projectChat.ts'

export function createWorkstreamsHost(config: typeof Config): WorkstreamsRoutesOptions {
  const store = createWorkstreamStore(config)
  return {
    store,
    now: workstreamNow,
    identityTime: workstreamIdentityTime,
    today: store.today,
    projectNotebook: {
      projectsDir: config.DIR_PROJECTS,
      timeDir: config.DIR_TIME,
      when: () => {
        try {
          return fetchNowSync({ timeDir: config.DIR_TIME, headless: config.HEADLESS }).plainDateTime
        } catch {
          return new PlainDateTime()
        }
      },
    },
    syncProjects: (place) =>
      syncNotebookProjects({ store, projectsDir: config.DIR_PROJECTS, now: workstreamNow, place }),
    capture: async (input, signal, documents) => {
      const timeout = AbortSignal.timeout(input.documents ? 180_000 : 30_000)
      const captureSignal = signal ? AbortSignal.any([signal, timeout]) : timeout
      captureSignal.throwIfAborted()
      let today: PlainDate
      try {
        today = fetchNowSync().normalize().plainDateTime.plainDate
      } catch {
        today = PlainDate.today()
      }
      const context = input.documents
        ? await gatherProjectChat(config, input, documents ?? { sources: [], limited: true }, today, captureSignal)
        : await loadCaptureContext(
            {
              notebookDir: config.DIR_BASE,
              timeDir: config.DIR_TIME,
              today,
              intent: [input.intent, ...input.answers.map((answer) => answer.answer)].join('\n'),
            },
            captureSignal,
          )
      captureSignal.throwIfAborted()
      return captureWorkstream(input, context, today, captureSignal)
    },
    draft: async (intent, selected) => {
      if (selected.length > 20) throw new WorkstreamError('Choose at most 20 sources for this initial review.')
      const sources: { id: string; path: string; label: string; sensitive: boolean; content: string }[] = []
      for (const source of selected) {
        const file = await store.resolveFile(source.path)
        if (!/\.(md|txt)$/i.test(file) || (await stat(file)).size > 1_000_000)
          throw new WorkstreamError('Choose a Markdown or text source under 1 MB.')
        sources.push({ ...source, content: (await readOptional(file))?.slice(0, 12000) ?? '' })
      }
      const existing = (await store.list())
        .filter((item) => !item.assignment)
        .slice(0, 100)
        .map(({ id, title, outcome, state, parentId, relations, activities }) => ({
          id,
          title,
          outcome,
          state,
          parentId,
          relations,
          activities: activities
            .slice(0, 12)
            .map(({ id, title, outcome, state, result }) => ({ id, title, outcome, state, result })),
          omittedActivities: Math.max(0, activities.length - 12),
        }))
      return draftWorkstream({
        objective: intent,
        existing,
        sources,
        now: workstreamNow(),
        today: store.today(),
      })
    },
    planDay: (id, activityId, day, revision) =>
      planWorkstreamDay({ store, timeDir: config.DIR_TIME, now: workstreamNow }, id, activityId, day, revision),
  }
}
