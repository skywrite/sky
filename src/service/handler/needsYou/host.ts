import * as path from 'node:path'
import type { AgentsHost } from '#lib/agents/host.ts'
import type { MoneyStore } from '#lib/money/store.ts'
import type { NeedsResponseRequests } from '#lib/needsResponse/mod.ts'
import type { WorkstreamRecord } from '#lib/workstreams/types.ts'
import { ZonedDateTime } from '#universal/dates/nbdt/mod.ts'
import { weekdayName } from '#universal/dates/whenLabel/mod.ts'
import type { ServiceNeedsResponseHost } from '../day/needsResponse.ts'
import type { FutureRoutesOptions } from '../future/mod.ts'
import type { OutboxRoutesOptions } from '../outbox/mod.ts'
import { requestHistory } from './agentHistory.ts'
import { type AgentAsk, createAgentWork } from './agents.ts'
import { createAside } from './aside.ts'
import { decisionRows } from './decisions.ts'
import { askedOnce, askOfMessage, messageId, messageRow } from './messages.ts'
import { moneyRows } from './money.ts'
import { outboxRows } from './outbox.ts'
import { promiseRows } from './owed.ts'
import { holdsOnly, piecesOf } from './pieces.ts'
import { askOfProject, projectDecisions, projectId, projectRow } from './projects.ts'
import { createPromises, type FindPromises } from './promises.ts'
import { createReadings, type ReadAsks } from './readings.ts'
import { type LinkOf, sentence } from './rows.ts'
import type { AsideReason, Need, NeedsYouReport, OffPage, Piece } from './types.ts'
import { daytime } from './when.ts'

export interface NeedsYouOptions {
  stateDir: string
  notebook: string
  timeDir: string
  /** The notebook's clock; throws until a first day is started */
  now: () => ZonedDateTime
  owner: () => Promise<string | undefined>
  /** Finds the page a name opens */
  links?: () => Promise<LinkOf>
  messages?: ServiceNeedsResponseHost
  decisions?: FutureRoutesOptions
  projects?: () => Promise<WorkstreamRecord[]>
  agents?: AgentsHost
  /** Shared with Waiting On, so an agent is asked once for both */
  askAgent?: AgentAsk
  outbox?: Pick<OutboxRoutesOptions, 'report'>
  money?: MoneyStore
  /** Test seams: production asks the model Settings assigns to Needs You */
  read?: ReadAsks
  find?: FindPromises
}

export class NeedsYouError extends Error {
  constructor(
    message: string,
    readonly status: 400 | 404 | 409 = 409,
  ) {
    super(message)
  }
}

const NONE: NeedsResponseRequests = { requests: [], records: [], lastScanAt: null, scanning: false, errors: [] }

/** What a check could not read, as the page says it. Sky's own trouble replying is Today's to report. */
function unreadable(errors: string[]): NeedsYouReport['failed'] {
  const google = '/settings/connections/google'
  const failed = new Map<string, NeedsYouReport['failed'][number]>()
  for (const error of errors) {
    if (error.startsWith('Automatic replies')) continue
    const account = /^Gmail \(([^)]+)\)(:| thread)/.exec(error)
    const [source, says, href] = error.startsWith('Captures:')
      ? ['Messages', 'Sky couldn’t read your saved conversations.', undefined]
      : account?.[2] === ' thread'
        ? ['Gmail', `Sky couldn’t read some mail in ${account[1]}.`, undefined]
        : ['Gmail', `Sky couldn’t read Gmail${account ? ` for ${account[1]}` : ''}.`, google]
    failed.set(says!, { source: source!, says: says!, ...(href ? { href } : {}) })
  }
  return [...failed.values()]
}

/** Gathers what only the owner can settle. Each source keeps its own records and its own way to settle them. */
export function createNeedsYouHost(options: NeedsYouOptions) {
  const file = (name: string) => path.join(options.stateDir, `${name}.json`)
  const clock = (): { now: ZonedDateTime; begun: boolean } => {
    try {
      return { now: daytime(options.now()), begun: true }
    } catch {
      return { now: new ZonedDateTime(), begun: false }
    }
  }
  const today = () => clock().now.plainDateTime.plainDate
  const readings = createReadings({
    file: file('readings'),
    owner: async () => (await options.owner()) ?? 'the owner',
    now: () => clock().now,
    read: options.read,
  })
  const promises = createPromises({
    file: file('promises'),
    notebook: options.notebook,
    timeDir: options.timeDir,
    today,
    find: options.find,
  })
  const aside = createAside({ file: file('aside'), timeDir: options.timeDir, today })
  const agentWork = options.agents && createAgentWork(options.agents, options.askAgent)
  /** The last trouble with each source, so a page that asks every minute does not fill the log with it */
  const trouble = new Map<string, string>()

  async function gather() {
    const { now, begun } = clock()
    const failed: NeedsYouReport['failed'] = []
    // One source out of reach leaves the rest of the page standing, and the page says which one it was.
    const from = async <T>(source: string, says: string, read: () => Promise<T>, empty: T): Promise<T> => {
      try {
        return await read()
      } catch (error) {
        if (trouble.get(source) !== String(error)) console.warn(`Needs You could not read ${source}:`, error)
        trouble.set(source, String(error))
        failed.push({ source, says })
        return empty
      }
    }
    const linkOf = (await options.links?.().catch(() => null)) ?? (() => null)
    const names = { now, linkOf }
    const continuing = new Map<string, Set<string>>()
    const [messages, projects, wanted, decisions, agents, drafts, owed, money] = await Promise.all([
      from(
        'Messages',
        'Sky couldn’t read who is waiting for a reply.',
        async () => (begun ? options.messages?.requests?.() : NONE),
        NONE,
      ),
      from('Projects', 'Sky couldn’t read your projects.', async () => options.projects?.(), []),
      aside.wanted(),
      from(
        'Decisions',
        'Sky couldn’t read your decisions.',
        async () => (options.decisions ? decisionRows(options.decisions, names) : []),
        [],
      ),
      from('Agents', 'Sky couldn’t reach your agents.', async () => agentWork?.(now, failed, continuing), []),
      from(
        'Outbox',
        'Sky couldn’t read the replies it prepared.',
        async () => (await options.outbox?.report())?.items,
        [],
      ),
      from('Promises', 'Sky couldn’t read your daily summaries.', () => promises.open(), {
        promises: [],
        through: null,
      }),
      from(
        'Money',
        'Sky couldn’t read pending Money decisions.',
        async () => (options.money ? moneyRows(options.money, now) : []),
        [],
      ),
    ])
    const { requests, records, lastScanAt, scanning, errors } = messages ?? NONE
    failed.push(...unreadable(errors))

    const questions = projectDecisions(projects ?? [])
    const { ready, reading } = await readings.of([...requests.map(askOfMessage), ...questions.map(askOfProject)])
    const quiet: { page: OffPage; version: string }[] = []
    const asked: Need[] = []
    let unread = 0
    const place = (id: string, row: Need, why: string) => {
      if (reading.has(id)) return
      const found = ready.get(id)
      if (!found) unread++
      if (found?.kind === 'none' && wanted[id] !== row.version) {
        quiet.push({ page: { id, line: row.line, why, time: row.time }, version: row.version })
      } else asked.push(row)
    }
    for (const group of askedOnce(requests, ready)) {
      const { id, source, receivedLocal } = group[0]!.item
      const why = `${source}, ${weekdayName(receivedLocal.slice(0, 10))}`
      place(messageId(id), messageRow(group, ready, names), why)
    }
    for (const question of questions) {
      const id = projectId(question)
      place(id, projectRow(question, ready.get(id), names), question.project.title)
    }

    // A single order may be held for approval while the rest of a batch is still underway.
    for (const row of money ?? []) {
      if (row.type === 'page' && row.agent && continuing.get(row.agent)?.has(row.id.slice('money:order:'.length)))
        row.requestState = 'continuing'
    }
    const targets = requests.map(({ target }) => target)
    const all = [
      ...asked,
      ...(decisions ?? []),
      ...(agents ?? []),
      ...(money ?? []),
      ...outboxRows(drafts ?? [], targets, now),
      ...promiseRows(owed.promises, names),
    ]
    const { needs, aside: off } = await aside.split(all)
    const report: NeedsYouReport = {
      today: now.plainDateTime.plainDate.ymd,
      begun,
      // What has a date comes first. The rest keeps the order its own page gives it.
      items: needs.sort((a, b) => (a.due?.at ?? '9999').localeCompare(b.due?.at ?? '9999')),
      reading: reading.size,
      unread,
      aside: off,
      quiet: quiet.map(({ page }) => page),
      handled: records
        .filter(({ status }) => status === 'sky')
        .map(({ key, time, sender, source, reason }) => ({
          key,
          at: time,
          line: sentence(`Answered {from} in ${source}.`, { fill: { from: sender }, linkOf }),
          why: reason ?? '',
        })),
      checked: lastScanAt,
      looking: scanning,
      failed,
      promisesThrough: owed.through,
    }
    return { report, quiet }
  }

  // Several tabs ask at once. They share one answer.
  let gathering: ReturnType<typeof gather> | null = null
  const current = () => {
    gathering ??= gather().finally(() => {
      gathering = null
    })
    return gathering
  }

  return {
    /**
     * `look` goes through the conversations again if that was a while ago. The page asks for it; the
     * sidebar's count, which every page shows, only reads what is known.
     */
    async report({ look = false } = {}) {
      if (look && clock().begun) options.messages?.refreshIfStale()
      return (await current()).report
    },
    async agentHistory(key: string, registration: string) {
      const host = options.agents
      if (!host || host.identity()) throw new NeedsYouError('Agent history is unavailable.', 404)
      const agent = (await host.list()).agents.find((a) => a.key === key && a.registration === registration)
      if (!agent) throw new NeedsYouError('This agent is no longer available.', 404)
      const history = await requestHistory(host, agent, options.money)
      // A replacement with the same name must never inherit the previous registration's decisions.
      if (!(await host.withAgent(key, async (current) => current.registration === registration)))
        throw new NeedsYouError('The agent changed. Refresh Needs You.')
      return history
    },
    /** Look at every conversation again now. */
    async check() {
      if (!clock().begun) throw new NeedsYouError('Start your first day, and Sky will look for what needs you.')
      await options.messages?.scan()
      return (await gather()).report
    },
    /** `seen` is what the row was about when the owner settled it. */
    async setAside(id: string, seen: Piece[], how: AsideReason) {
      const need = (await current()).report.items.find((item) => item.id === id)
      if (!need || !holdsOnly(need, seen))
        throw new NeedsYouError('This changed while you were looking at it. Review the latest version.')
      // The waiting list on Today is the same list, so a message leaves both at once.
      if (need.type === 'message' && (how === 'done' || how === 'not-mine')) {
        const pieces = piecesOf(need)
        // One answer earns its points once. A copy that has left since was answered, and has earned them.
        const earns = how === 'done' && pieces.length === seen.length
        for (const [at, { id, version }] of pieces.entries())
          await options.messages?.dismiss(id, version, earns && at === 0 ? 'responded' : 'dismissed')
      }
      await aside.set(need, how)
      return (await gather()).report
    },
    async bringBack(id: string) {
      const unasked = (await current()).quiet.find(({ page }) => page.id === id)
      if (unasked) await aside.want(id, unasked.version)
      else {
        const entry = await aside.back(id)
        if (!entry) throw new NeedsYouError('This is already back on the page.', 404)
        if (id.startsWith(messageId('')) && (entry.how === 'done' || entry.how === 'not-mine'))
          for (const each of entry.pieces) await options.messages?.undismiss(each.id)
      }
      return (await gather()).report
    },
    /** For tests: resolves once nothing is being read in the background. */
    settled: () => Promise.all([readings.settled(), promises.settled()]),
  }
}
export type NeedsYouHost = ReturnType<typeof createNeedsYouHost>
