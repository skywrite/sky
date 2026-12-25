import * as path from 'node:path'
import { SendPermissions } from '#lib/messaging/permissions.ts'
import { KeychainSecretsProvider } from '#lib/secrets/KeychainSecretsProvider.ts'
import { installWaitingAutomation, readWaitingAutomation } from '#lib/waitingOn/automation.ts'
import { runWaitingCheck, waitingStore } from '#lib/waitingOn/run.ts'
import { createWritingLessons } from '#lib/writingVoice/runtime.ts'
import type * as Config from '#shared/config.ts'
import { fetchNowSync } from '#shared/nbfs/mod.ts'
import { hold } from '../../activity.ts'
import type { WaitingSource } from './host.ts'
import { createNudges } from './nudges.ts'

/** Waiting On over the owner's notebook and accounts. */
export function createServiceWaitingOn(config: typeof Config, ownerAddresses: () => Promise<string[]>): WaitingSource {
  const secrets = new KeychainSecretsProvider()
  const store = waitingStore(config)
  return {
    store,
    check: async () => {
      const release = hold('Waiting On check')
      try {
        const rules = (await readWaitingAutomation(config))?.rules
        return await runWaitingCheck(config, { secrets, now: fetchNowSync, rules, ownerAddresses })
      } finally {
        release()
      }
    },
    automation: {
      read: () => readWaitingAutomation(config),
      install: () => installWaitingAutomation(config),
    },
    nudge: createNudges({
      store,
      lessons: createWritingLessons(config),
      directory: path.join(config.DIR_STATE, 'waiting-on'),
      permissions: new SendPermissions(config.DIR_STATE),
      secrets,
      now: fetchNowSync,
    }),
  }
}
