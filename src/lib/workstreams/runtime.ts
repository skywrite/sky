import type * as Config from '#config'
import { fetchNowSync } from '#shared/nbfs/mod.ts'
import { PlainDate } from '#universal/dates/nbdt/mod.ts'
import { createWorkstreamStorage } from './storage.ts'
import { WorkstreamStore } from './store.ts'

export function workstreamStoreArgs(config: typeof Config) {
  const storage = createWorkstreamStorage(config)
  return [
    storage.dir,
    storage.stateDir,
    config.DIR_BASE,
    () => {
      try {
        return fetchNowSync({ timeDir: config.DIR_TIME, headless: config.HEADLESS }).plainDateTime.plainDate.ymd
      } catch {
        // A new notebook can receive work before its first journal day.
        return PlainDate.today().ymd
      }
    },
    storage.contentRoot,
    storage.initialize,
  ] as const
}

export function createWorkstreamStore(config: typeof Config) {
  return new WorkstreamStore(...workstreamStoreArgs(config))
}
