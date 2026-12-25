import type { AgentsHost } from '#lib/agents/host.ts'
import type { MoneyStore } from '#lib/money/store.ts'
import type { NeedsResponseRequests } from '#lib/needsResponse/mod.ts'
import type { ReplyCommand, ReplyView } from '#lib/needsResponse/replies.ts'
import type { WaitingAutomation } from '#lib/waitingOn/automation.ts'
import type { CheckResult } from '#lib/waitingOn/check.ts'
import { versionOf } from '#lib/waitingOn/nudge.ts'
import { clockOr } from '#lib/waitingOn/run.ts'
import { nextWorkday } from '#lib/waitingOn/standing.ts'
import type { WaitingFile, WaitingStore } from '#lib/waitingOn/store.ts'
import { isClosed, lastStep, stampOf, type Step, type WaitingItem, WEIGHTS } from '#lib/waitingOn/types.ts'
import { Instant, instantNow, PlainDate, type ZonedDateTime } from '#universal/dates/nbdt/mod.ts'
import { type AgentAsk, createAgentAsk } from '../needsYou/agents.ts'
import { type LinkOf, sentence } from '../needsYou/rows.ts'
import type { NeedSentence } from '../needsYou/types.ts'
import { daytime } from '../needsYou/when.ts'
import { agentWork } from './agents.ts'
import { moneyWaitingRows } from './money.ts'
import { askOf, closedRow, isRecent, rowOf } from './rows.ts'
import type { SettleWay, WaitingReport, WaitingRow } from './types.ts'

/** What the notebook and its accounts provide. */
export interface WaitingSource {
  store: WaitingStore
  /** Reads what is new and brings the list up to date */
  check: () => Promise<CheckResult>
  /** The automation that keeps the list, and how it gets into the notebook */
  automation?: { read: () => Promise<WaitingAutomation | null>; install: () => Promise<void> }
  /** Writes, shows and sends the note that asks someone again */
  nudge?: (id: string, version: string, command: ReplyCommand, signal?: AbortSignal) => Promise<ReplyView>
}

export interface WaitingOptions extends WaitingSource {
  /** The notebook's clock; throws until a first day is started */
  now: () => ZonedDateTime
  /** Finds the page a name opens */
  links?: () => Promise<LinkOf>
  /** Who waits for the owner's answer on Needs You */
  requests?: () => Promise<NeedsResponseRequests>
  agents?: AgentsHost
  askAgent?: AgentAsk
  money?: MoneyStore
}

export class WaitingError extends Error {
  constructor(
    message: string,
    readonly status: 400 | 404 | 409 = 409,
  ) {
    super(message)
  }
}

/** The page reads again when it is opened after this long. In between, the automation does. */
const FRESH_MS = 10 * 60_000
const CHANGED = 'This changed while you were looking at it. Review the latest version.'

const ago = (at: string) => Instant.from(instantNow()).epochMilliseconds - Instant.from(at).epochMilliseconds
const began = ({ steps }: WaitingItem) => steps[0]!.at
const ended = (item: WaitingItem) => lastStep(item).at

/** The one to start with comes first: what weighs most, then the day missed most recently, then the newest. */
const urgency = (a: WaitingItem, b: WaitingItem): number =>
  WEIGHTS.indexOf(a.weight) - WEIGHTS.indexOf(b.weight) ||
  (b.due ?? '').localeCompare(a.due ?? '') ||
  began(b).localeCompare(began(a))

/** What is due first, then what has no day, the newest first. */
const soonest = (a: WaitingItem, b: WaitingItem): number =>
  (a.due ?? '9999').localeCompare(b.due ?? '9999') || began(b).localeCompare(began(a))

/** "Jane Doe is waiting on you." With more of them: "Jane Doe, Sam Lee and 2 more are waiting on you." */
function onOwner(people: string[], linkOf: LinkOf): NeedSentence {
  const [a = '', b = '', ...more] = people
  const who = !b ? '{a} is' : more.length ? `{a}, {b} and ${more.length} more are` : '{a} and {b} are'
  return sentence(`${who} waiting on you.`, { fill: { a, ...(b ? { b } : {}) }, linkOf })
}

export function createWaitingHost(options: WaitingOptions) {
  const { store, automation } = options
  const ask = options.askAgent ?? (options.agents && createAgentAsk(options.agents))
  const clock = () => daytime(clockOr(options.now))
  const stamp = () => stampOf(clockOr(options.now))
  let working: Promise<unknown> | null = null

  /** One check at a time. What goes wrong is kept with the list, where the page reads it. */
  function start(): void {
    working ??= options
      .check()
      .catch((error: unknown) => console.warn('Waiting On could not finish checking:', error))
      .finally(() => {
        working = null
      })
  }

  function due({ running, tried, checked, problem }: WaitingFile): boolean {
    if (running || working) return false
    // A check cut off by a restart goes on where it stopped. One that failed waits before it tries again.
    const cutOff = tried !== null && !problem && (checked === null || checked < tried)
    return tried === null || cutOff || ago(tried) > FRESH_MS
  }

  async function report(list: WaitingFile): Promise<WaitingReport> {
    const now = clock()
    const today = now.plainDateTime.plainDate.ymd
    const linkOf = (await options.links?.().catch(() => null)) ?? (() => null)
    const failed = [...list.failed]
    const [requests, agents, kept, moneyRows] = await Promise.all([
      options.requests?.().catch(() => null) ?? null,
      options.agents && ask
        ? agentWork(options.agents, ask, now).catch((): WaitingRow[] => {
            failed.push({ source: 'Agents', says: 'Sky couldn’t reach your agents.' })
            return []
          })
        : [],
      automation?.read().catch(() => null) ?? null,
      options.money
        ? moneyWaitingRows(options.money, today).catch((): WaitingRow[] => {
            failed.push({ source: 'Money', says: 'Sky couldn’t read expected deliveries or payouts.' })
            return []
          })
        : [],
    ])
    const open = list.items.filter((item) => !isClosed(item))
    // A question of theirs counts once: on Needs You when it is there, and on this page when it isn't.
    const asked = new Set(requests?.requests.map(({ conversation }) => conversation))
    const onNeedsYou = open.filter((item) => item.state === 'stuck' && asked.has(askOf(item).talk ?? ''))
    const rows = open
      .filter((item) => !onNeedsYou.includes(item))
      .map((item) => ({ item, row: rowOf(item, { now, linkOf }) }))
    const group = (name: WaitingRow['group'], order: typeof urgency) => [
      ...rows
        .filter(({ row }) => row.group === name)
        // What the owner already asked about again makes room for what they haven't.
        .sort((a, b) => Number(a.row.nudged ?? false) - Number(b.row.nudged ?? false) || order(a.item, b.item))
        .map(({ row }) => row),
      ...agents.filter((row) => row.group === name),
      ...moneyRows.filter((row) => row.group === name),
    ]
    const lately = list.items
      .filter((item) => isRecent(item, today, 7))
      .sort((a, b) => ended(b).localeCompare(ended(a)))
    // What someone sent stays on the page for that day and the next. The owner knows what they took off themselves.
    const back = lately.filter(
      (item) => item.state === 'delivered' && isRecent(item, today, 1) && lastStep(item).words !== undefined,
    )
    return {
      today,
      rows: [
        ...group('off', urgency),
        ...group('quiet', urgency),
        ...back.map((item) => rowOf(item, { now, linkOf })),
        ...group('track', soonest),
      ],
      stuck: onNeedsYou.length ? onOwner([...new Set(onNeedsYou.map(({ who }) => who))], linkOf) : null,
      closed: lately.filter((item) => !back.includes(item)).map((item) => closedRow(item, today, linkOf)),
      checked: list.checked,
      looking: list.running !== null || working !== null,
      reached: list.checked === null ? (list.running?.through?.slice(0, 10) ?? null) : null,
      stopped: list.problem !== null,
      failed,
      automation: kept && {
        name: kept.name,
        active: kept.active,
        href: `/automations/${encodeURIComponent(kept.name)}`,
      },
    }
  }

  async function edit(id: string, version: string | null, change: (item: WaitingItem) => WaitingItem) {
    let found = false
    const list = await store.change((all) => ({
      ...all,
      items: all.items.map((item) => {
        if (item.id !== id || (version !== null && versionOf(item) !== version)) return item
        found = true
        return change(item)
      }),
    }))
    if (!found) throw new WaitingError(CHANGED)
    return report(list)
  }

  return {
    /** `look` is for the page itself: it brings the automation along the first time, and reads what is new. */
    async report({ look = false } = {}): Promise<WaitingReport> {
      const list = await store.read()
      if (look) {
        await automation?.install().catch((error: unknown) => {
          console.warn('Waiting On could not add its automation:', error)
        })
        if (due(list)) start()
      }
      return report(list)
    },
    /** Read what is new now. The page follows along while it runs. */
    async check(): Promise<WaitingReport> {
      const list = await store.read()
      if (!list.running) start()
      return report(list)
    },
    settle(id: string, version: string, how: SettleWay): Promise<WaitingReport> {
      const { plainDate } = clock().plainDateTime
      const step = (kind: Step['kind']): Step => ({ kind, at: stamp(), by: null })
      return edit(id, version, (item) => {
        if (how === 'have') return { ...item, state: 'delivered', steps: [...item.steps, step('delivered')] }
        if (how === 'drop') return { ...item, state: 'dropped', steps: [...item.steps, step('dropped')] }
        const monday = new PlainDate(plainDate.ymd).addDays(8 - plainDate.dayOfWeek).ymd
        return { ...item, hold: how === 'week' ? monday : nextWorkday(plainDate.ymd) }
      })
    },
    bringBack(id: string): Promise<WaitingReport> {
      return edit(id, null, ({ why: _, ...item }) => ({
        ...item,
        hold: null,
        ...(isClosed(item)
          ? { state: 'open' as const, steps: [...item.steps, { kind: 'back' as const, at: stamp(), by: null }] }
          : {}),
      }))
    },
    async nudge(id: string, version: string, command: ReplyCommand, signal?: AbortSignal): Promise<ReplyView> {
      if (!options.nudge) throw new WaitingError('Sky can’t send messages here.', 404)
      return options.nudge(id, version, command, signal)
    },
    /** For tests: resolves once nothing is being read. */
    settled: async () => {
      while (working) await working
    },
  }
}
export type WaitingHost = ReturnType<typeof createWaitingHost>
