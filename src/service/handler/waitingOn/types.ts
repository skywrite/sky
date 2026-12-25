import type { NeedDue, NeedSentence, OffPage } from '../needsYou/types.ts'

/** What Waiting On lists: everything another person or an agent owes the owner. */

/** What has slipped first, then what nobody has said a word about, what came back, and all that is fine. */
export const WAITING_GROUPS = ['off', 'quiet', 'delivered', 'track'] as const
export type WaitingGroup = (typeof WAITING_GROUPS)[number]

/** One thing that was said about it, and where to read it. */
export interface WaitingFact {
  /** "You asked", "Jane said" */
  says: string
  words: string
  /** From meeting notes, so nobody's exact words */
  notes?: boolean
  /** "9:15", "Mon", "Jan 7" */
  when: string
  /** The saved file that holds it, relative to the notebook */
  file?: string
  /** The same outside Sky, for what is not in the notebook */
  link?: string
}

/** What a row says once the owner has dealt with it, with the thing and the person filled in. */
export const DEALT = {
  nudge: 'You nudged {who} about {what}.',
  have: 'You have {what} from {who}.',
  drop: 'You no longer need {what} from {who}.',
}

export interface WaitingRow {
  id: string
  /** Changes with everything that happens to it, so nobody settles something they haven't seen */
  version: string
  group: WaitingGroup
  who: string
  /** The thing itself: "the signed NDA" */
  what: string
  line: NeedSentence
  /** The messenger, or the part of Sky, it was asked in */
  via: string
  /** At the row's edge: the day it is due, how late it is, or since when it has been open */
  when: Pick<NeedDue, 'text' | 'tone'>
  /** The same at more length, once it is open */
  note: string
  facts: WaitingFact[]
  /** Where a note to them goes, such as "Slack". Absent when Sky knows no conversation with them. */
  to?: string
  /** The owner asked again and gives them time to answer */
  nudged?: true
  /** They can't go on until the owner answers, and this is where: in the messenger, or the saved message's page */
  answer?: { via: string; link?: string; file?: string }
  /** Its own page, for an agent's work */
  href?: string
}

export interface WaitingReport {
  today: string
  rows: WaitingRow[]
  /** They can't go on until the owner answers a message on Needs You, which is where it counts. */
  stuck: NeedSentence | null
  /** What came off the list in the last week, with the way back */
  closed: OffPage[]
  /** When Sky last got through everything; null before the first time */
  checked: string | null
  /** Sky is reading right now */
  looking: boolean
  /** While the first check runs: the day it has reached, or null at its start */
  reached: string | null
  /** The last check stopped before the end */
  stopped: boolean
  /** What it could not read, in words that name it */
  failed: { source: string; says: string; href?: string }[]
  /** The automation that keeps the list; null once the owner has deleted it */
  automation: { name: string; active: boolean; href: string } | null
}

/** The ways to be done with something, for now or for good. */
export const SETTLE_WAYS = ['have', 'drop', 'tomorrow', 'week'] as const
export type SettleWay = (typeof SETTLE_WAYS)[number]
