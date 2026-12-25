import * as path from 'node:path'
import type * as Config from '#config'
import { listOwnAddresses } from '#lib/google/ownAddresses.ts'
import { createGmailInboxClient } from '#lib/needsResponse/gmailClient.ts'
import { isOwnerAuthor } from '#lib/needsResponse/sender.ts'
import type { SecretsProvider } from '#lib/secrets/SecretsProvider.ts'
import { loadOwnerNames } from '#shared/models/AboutMe/loadOwnerNames.ts'
import { ZonedDateTime } from '#universal/dates/nbdt/mod.ts'
import { WAITING_RULES } from './automation.ts'
import { type CheckResult, checkWaiting } from './check.ts'
import { gatherEvidence } from './evidence.ts'
import { createReader } from './read.ts'
import { createWaitingStore, type WaitingStore } from './store.ts'

export const waitingStore = (config: Pick<typeof Config, 'DIR_STATE'>): WaitingStore =>
  createWaitingStore(path.join(config.DIR_STATE, 'waiting-on', 'list.json'))

/** The notebook's clock, or the computer's while no day has been started yet. */
export function clockOr(now: () => ZonedDateTime): ZonedDateTime {
  try {
    return now()
  } catch {
    return new ZonedDateTime()
  }
}

/** One check of everything Sky can read. The automation runs it on its schedule, the page when it is opened. */
export async function runWaitingCheck(
  config: typeof Config,
  options: {
    secrets: SecretsProvider
    now: () => ZonedDateTime
    rules?: string
    /** How many batches to read at most. A long absence is then caught up on over several checks. */
    batches?: number
    ownerAddresses?: () => Promise<string[]>
    signal?: AbortSignal
  },
): Promise<CheckResult> {
  const now = clockOr(options.now)
  const [names, addresses] = await Promise.all([
    loadOwnerNames(config.FILE_ABOUT_ME),
    (options.ownerAddresses ?? (() => listOwnAddresses(options.secrets)))().catch(() => []),
  ])
  return checkWaiting(
    {
      store: waitingStore(config),
      gather: (since) =>
        gatherEvidence({
          notebook: config.DIR_BASE,
          timeDir: config.DIR_TIME,
          slackDmsDir: path.join(config.DIR_STATE, 'slack', 'dms'),
          slackFollowsDir: config.DIR_STATE_FOLLOW_SLACK_ACTIVE,
          ...since,
          timezone: now.timezone,
          ownerNames: names,
          ownerAddresses: addresses,
          gmail: createGmailInboxClient(options.secrets),
        }),
      read: createReader(),
      owner: names[0] ?? 'the owner',
      isOwner: (name) => isOwnerAuthor(name, names, addresses),
      rules: options.rules ?? WAITING_RULES.trim(),
      now: () => now,
      batches: options.batches,
    },
    options.signal,
  )
}
