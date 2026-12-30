import * as path from 'node:path'
import { Hono } from 'hono'
import { slackConnection } from '#commands/all/slack/lib/agentSlack.ts'
import { requestSlackApi } from '#commands/all/slack/lib/slack-api.ts'
import type { LiveChatAccess } from '#commands/lib/chat/liveChats.ts'
import { BeeperClient, BeeperError, grantExpired, loadBeeperGrant } from '#lib/beeper/mod.ts'
import { type MacSenderLookup, openMacSenderLookup } from '#lib/macMessages/mod.ts'
import { createGmailInboxClient } from '#lib/needsResponse/gmailClient.ts'
import {
  createDayResolver,
  createNeedsResponseHost,
  createNeedsResponseScreen,
  type NeedsResponseHost,
  type NeedsResponseRequests,
} from '#lib/needsResponse/mod.ts'
import { resolveNeedsResponseSlackPermalink } from '#lib/needsResponse/slackPermalink.ts'
import { KeychainSecretsProvider } from '#lib/secrets/KeychainSecretsProvider.ts'
import type { SecretsProvider } from '#lib/secrets/SecretsProvider.ts'
import { decisionModel } from '#shared/ai/decisions.ts'
import type * as Config from '#shared/config.ts'
import { loadOwnerNames } from '#shared/models/AboutMe/loadOwnerNames.ts'
import type MarkdownStore from '#shared/models/Markdown/Store/mod.ts'
import { fetchNowSync, readDaySync } from '#shared/nbfs/mod.ts'
import { Instant, PlainDate } from '#universal/dates/nbdt/mod.ts'
import { createScoreLookup } from '../../scoring/contacts.ts'
import type { Store } from '../../store.ts'
import { createNeedsResponseMoveRoutes, type NeedsResponseMoveOptions } from './needsResponseMove.ts'
import { serviceReplies, registerReplies } from './replies.ts'

export interface ServiceNeedsResponseHost extends NeedsResponseHost {
  connectChats?: (access: LiveChatAccess) => void
  /** The list with the exchange behind each row, for Needs You */
  requests?: () => Promise<NeedsResponseRequests>
}

export function createServiceNeedsResponseHost(options: {
  config: typeof Config
  store: Store
  markdownStore: () => MarkdownStore | null
  ownerAddresses?: () => Promise<string[]>
  secrets?: SecretsProvider
  /** When the owner last left a day for the night (review/idle.ts). */
  lastLeft?: () => Promise<{ day: string; at: number } | null>
}): ServiceNeedsResponseHost {
  const secrets = options.secrets ?? new KeychainSecretsProvider()
  const scoreLookup = createScoreLookup(options.store)
  const gmail = createGmailInboxClient(secrets)

  // Refresh Mac Contacts lookup every 10 minutes in the background so newly added contacts take effect cleanly.
  const MAC_CONTACTS_TTL_MS = 10 * 60_000
  let macContacts: MacSenderLookup | null = null
  let macContactsLoadedAt = 0
  let macContactsLoading: Promise<void> | null = null
  const refreshMacContacts = () => {
    const now = performance.now()
    if (macContactsLoading || (macContactsLoadedAt > 0 && now - macContactsLoadedAt < MAC_CONTACTS_TTL_MS)) return
    macContactsLoading = openMacSenderLookup()
      .then((lookup) => {
        macContacts = lookup
        macContactsLoadedAt = performance.now()
      })
      .catch(() => {
        macContactsLoadedAt = performance.now()
      })
      .finally(() => {
        macContactsLoading = null
      })
  }
  refreshMacContacts()

  const startOf = (date: string): number | null => {
    try {
      return readDaySync(new PlainDate(date), options.config.DIR_TIME).started?.epochMilliseconds ?? null
    } catch {
      return null
    }
  }

  let liveChats: LiveChatAccess = () => []
  const host = createNeedsResponseHost({
    stateDir: path.join(options.config.DIR_USER_DATA, 'state', 'needs-response'),
    markdownBaseDir: options.config.DIR_BASE,
    createReplies: (queue) => serviceReplies(options.config, secrets, gmail, queue, () => liveChats()),
    timeDir: options.config.DIR_TIME,
    slackDmsDir: path.join(options.config.DIR_STATE, 'slack', 'dms'),
    slackFollowActiveDir: options.config.DIR_STATE_FOLLOW_SLACK_ACTIVE,
    getOwnerNames: () => loadOwnerNames(options.config.FILE_ABOUT_ME),
    getOwnerAddresses: options.ownerAddresses,
    getSenderLookup: () => {
      refreshMacContacts()
      return {
        people: options.markdownStore()?.people ?? null,
        scoreLookup,
        macContacts,
      }
    },
    getTimezone: () => fetchNowSync().timezone,
    // The score follows notebook days: a day stays open past midnight until the next one is started.
    getDayOf: () => createDayResolver({ timezone: fetchNowSync().timezone, startOf }),
    getDays: async () => {
      const left = (await options.lastLeft?.().catch(() => null)) ?? null
      return { startOf, leftAt: (date) => (left?.day === date ? left.at : null) }
    },
    today: () => fetchNowSync().plainDateTime.plainDate,
    now: () => Instant.fromEpochMilliseconds(fetchNowSync().epochMilliseconds),
    gmail,
    resolveSlackPermalink: async (workspace, channel, ts) => {
      const credentials = await slackConnection.credentials(workspace)
      return resolveNeedsResponseSlackPermalink(workspace, channel, ts, (method, params) =>
        requestSlackApi(credentials, method, params),
      )
    },
    createScreen: async () => {
      const model = decisionModel('default', { secrets })
      if (!(await model.hasKey())) return null
      return createNeedsResponseScreen(model)
    },
    openBeeper: async (chatId) => {
      await openBeeperChatInApp(secrets, chatId)
    },
  })
  return {
    ...host,
    connectChats: (access) => {
      liveChats = access
    },
  }
}

function checkSameOrigin(req: Request): string | null {
  const origin = req.headers.get('Origin')
  if ((origin && origin !== new URL(req.url).origin) || req.headers.get('Sec-Fetch-Site') === 'cross-site') {
    return 'Open Needs Response from the Sky app.'
  }
  return null
}

/** HTTP routes mounted under `/day` for the Today Needs Response section. */
export function createNeedsResponseRoutes(host: NeedsResponseHost, move?: NeedsResponseMoveOptions): Hono {
  const app = new Hono()
  if (host.replies) registerReplies(app, host.replies, checkSameOrigin)
  if (move) app.route('/', createNeedsResponseMoveRoutes(host, move, checkSameOrigin))

  app.get('/needs-response', async (c) => {
    const result = await host.list()
    host.refreshIfStale()
    return c.json(result)
  })

  app.get('/needs-response/score', async (c) => c.json(await host.score()))

  app.get('/needs-response/missed', async (c) => c.json(await host.missed()))

  app.post('/needs-response/missed', async (c) => {
    const blocked = checkSameOrigin(c.req.raw)
    if (blocked) return c.json({ error: blocked }, 403)
    if (!c.req.header('Content-Type')?.startsWith('application/json')) {
      return c.json({ error: 'Expected a JSON request.' }, 400)
    }
    const body = (await c.req.json().catch(() => null)) as { id?: unknown; version?: unknown } | null
    if (!body || typeof body.id !== 'string' || !body.id || typeof body.version !== 'string' || !body.version) {
      return c.json({ error: 'Choose a conversation to add.' }, 400)
    }
    const list = await host.addMissed(body.id, body.version)
    if (!list)
      return c.json({ error: 'This conversation changed or left the list. Refresh to see the latest messages.' }, 409)
    return c.json(list)
  })

  app.post('/needs-response/refresh', async (c) => {
    const blocked = checkSameOrigin(c.req.raw)
    if (blocked) return c.json({ error: blocked }, 403)
    const report = await host.scan()
    const list = await host.list()
    return c.json({ ...list, report })
  })

  app.post('/needs-response/dismiss', async (c) => {
    const blocked = checkSameOrigin(c.req.raw)
    if (blocked) return c.json({ error: blocked }, 403)
    if (!c.req.header('Content-Type')?.startsWith('application/json')) {
      return c.json({ error: 'Expected a JSON request.' }, 400)
    }
    const body = (await c.req.json().catch(() => null)) as { id?: unknown; version?: unknown; how?: unknown } | null
    if (!body || typeof body.id !== 'string' || !body.id || typeof body.version !== 'string' || !body.version) {
      return c.json({ error: 'Choose an item to clear.' }, 400)
    }
    // The tick says the message was answered and earns its points; the X clears it for nothing.
    return c.json(await host.dismiss(body.id, body.version, body.how === 'responded' ? 'responded' : 'dismissed'))
  })

  app.post('/needs-response/undismiss', async (c) => {
    const blocked = checkSameOrigin(c.req.raw)
    if (blocked) return c.json({ error: blocked }, 403)
    if (!c.req.header('Content-Type')?.startsWith('application/json')) {
      return c.json({ error: 'Expected a JSON request.' }, 400)
    }
    const body = (await c.req.json().catch(() => null)) as { id?: unknown } | null
    if (!body || typeof body.id !== 'string' || !body.id) {
      return c.json({ error: 'Choose an item to restore.' }, 400)
    }
    return c.json(await host.undismiss(body.id))
  })

  app.post('/needs-response/open', async (c) => {
    const blocked = checkSameOrigin(c.req.raw)
    if (blocked) return c.json({ error: blocked }, 403)
    if (!c.req.header('Content-Type')?.startsWith('application/json')) {
      return c.json({ error: 'Expected a JSON request.' }, 400)
    }
    const body = (await c.req.json().catch(() => null)) as { id?: unknown } | null
    if (!body || typeof body.id !== 'string' || !body.id) {
      return c.json({ error: 'Choose a conversation to open.' }, 400)
    }
    try {
      await host.openInApp(body.id)
      return c.json({ ok: true })
    } catch (error) {
      const status =
        typeof (error as { status?: unknown })?.status === 'number' ? (error as { status: number }).status : 400
      return c.json({ error: error instanceof Error ? error.message : String(error) }, status as 400 | 409 | 503)
    }
  })

  return app
}

export class BeeperOpenError extends Error {
  constructor(
    message: string,
    readonly status: 400 | 409 | 503 = 400,
  ) {
    super(message)
    this.name = 'BeeperOpenError'
  }
}

export function beeperOpenError(error: unknown): unknown {
  if (!(error instanceof BeeperError)) return error
  const status =
    error.kind === 'unavailable' || error.kind === 'unresponsive' ? 503 : error.kind === 'unauthorized' ? 409 : 400
  return new BeeperOpenError(error.message, status)
}

async function openBeeperChatInApp(secrets: SecretsProvider, chatId: string): Promise<void> {
  try {
    const grant = await loadBeeperGrant(secrets)
    if (!grant) throw new BeeperOpenError('Connect Beeper in Settings before Sky can reach this chat.', 409)
    if (grantExpired(grant))
      throw new BeeperOpenError('The Beeper connection expired. Reconnect Beeper in Settings.', 409)
    const result = await new BeeperClient(grant.token).focus({ chatID: chatId })
    if (!result.success) throw new BeeperOpenError('Beeper could not open this chat.', 503)
  } catch (error) {
    throw beeperOpenError(error)
  }
}

export type { NeedsResponseHost }
