import type { AssignmentSummary, RequestRecord } from '#lib/agents/assignments.ts'
import type { BrowserHandoff } from '#lib/agents/browserHandoff.ts'
import type { FolderChange } from '#lib/agents/folders/protocol.ts'
import type { ReviewStage } from '#lib/involvement/discussion.ts'
import type { NeedsResponseItem } from '#lib/needsResponse/types.ts'
import type { RequestCategory } from '#universal/agentRequests.ts'

/** What Needs You lists: the situations only the owner can settle, gathered from every part of Sky. */

export const NEED_KINDS = ['response', 'decision', 'review', 'direction', 'followthrough'] as const
export type NeedKind = (typeof NEED_KINDS)[number]

/** A name in a sentence, and the page it opens. */
export interface NeedName {
  name: string
  href: string
}

/** One plain sentence. The page turns the names in it into links. */
export interface NeedSentence {
  text: string
  names: NeedName[]
}

export interface NeedDue {
  /** `YYYY-MM-DD` or `YYYY-MM-DD HH:MM`, on the notebook's clock */
  at: string
  /** As the row says it: "by Thu", "by 11:00", "was due Mon" */
  text: string
  /** As a sentence says it: "Thursday", "Jan 22" */
  word: string
  tone?: 'soon' | 'late'
}

/** An answer short enough for a button, and what it says in full. */
export interface NeedAnswer {
  short: string
  says: string
}

export interface NeedOption {
  title: string
  short: string
  why: string
  /** Sky's reason for this one, once its assessment has been shown to the person */
  suggested?: string
}

/** One thing a row stands for. Its version changes when its words do. */
export interface Piece {
  id: string
  version: string
}

/** Where the work is, and what the page needs to open it. */
export type NeedWork =
  | { type: 'browser'; agent: string; name: string; registration: string; handoff: BrowserHandoff }
  | {
      type: 'message'
      message: NeedsResponseItem
      answers?: NeedAnswer[]
      /** Earlier messages with the same ask. They are settled along with it. */
      repeats?: Piece[]
    }
  | {
      type: 'decision'
      name: string
      revision: string
      options: NeedOption[]
      /** The day Future counts as today, for the record of the decision */
      day: string
      href: string
    }
  | {
      type: 'project'
      project: string
      title: string
      activity: string
      revision: string
      question: string
      notes: string
      recommendation: string
      answers?: NeedAnswer[]
      href: string
    }
  | {
      type: 'code-review'
      projectName: string
      agent: string
      name: string
      registration: string
      reviewing: boolean
      stage?: ReviewStage
      proposal: string
    }
  | {
      type: 'assignment'
      apps?: AssignmentSummary['apps']
      requestApp?: AssignmentSummary['requestApp']
      agent: string
      name: string
      registration: string
      work: string
      /** Its draft waits for approval, its question for an answer, an interactive update invites feedback, or it stopped on a problem */
      status: 'review' | 'waiting' | 'failed' | 'invitation'
      hasView?: boolean
      href: string
    }
  | {
      type: 'folder'
      agent: string
      name: string
      registration: string
      request: string
      folder: string
      change: FolderChange
      folderScope?: string
    }
  | {
      type: 'send'
      agent: string
      name: string
      registration: string
      request: string
      /** The account it goes out from, and exactly where it goes */
      from: string
      to: string
      subject?: string
      text: string
      verb: 'send' | 'submit' | 'dataset'
    }
  | { type: 'promise'; words: string; day: string; file: string; todo: string; list: string }
  /** Settled on a page Sky already has */
  | {
      type: 'page'
      href: string
      agent?: string
      registration?: string
      action?: 'Answer' | 'Review'
    }

/** Notebook-local time of the source event. A day-only source has no invented clock time. */
export interface NeedTime {
  at: string
  label: string
}

export type Need = {
  time?: NeedTime
  limit?: Pick<AssignmentSummary, 'id' | 'scheduleNote' | 'dailyLimit' | 'feedbackStatus'>
  requestCategory?: RequestCategory
  /** Progress of this piece of work, independent of deadlines and other assignments. */
  requestState?: 'blocked' | 'continuing' | 'finished'
  id: string
  /** Changes when the thing itself does. What was set aside comes back early with it. */
  version: string
  kind: NeedKind
  line: NeedSentence
  /** Keep the actual ask readable separately from its source on compact screens. */
  prompt?: { context: string; text: string }
  /** The messenger, or the part of Sky, it came from */
  via: string
  due?: NeedDue
  /** It can't wait: it is needed today, or it is late and still matters */
  urgent: boolean
} & NeedWork

/** Why something is off the page. `today` put a to-do on the day; the rest say it themselves. */
export const ASIDE_REASONS = ['later', 'today', 'done', 'not-mine', 'not-promised'] as const
export type AsideReason = (typeof ASIDE_REASONS)[number]

/** Something that is not on the page, with the reason and a way back. */
export interface OffPage {
  time?: NeedTime
  agent?: string
  registration?: string
  id: string
  line: NeedSentence
  why: string
}

export type RequestReceipt = Omit<RequestRecord, 'work'> & {
  source: 'Work' | 'Improvements' | 'Money' | 'Software' | 'Activity'
  href?: string
}

export interface AgentRequestHistory {
  items: RequestReceipt[]
  unavailable: string[]
  needsUpdate?: boolean
}

export interface NeedsYouReport {
  today: string
  /** A day has been started. Before the first one Sky looks for no messages. */
  begun: boolean
  items: Need[]
  /** Requests Sky is reading right now. They join the list once it knows what they ask. */
  reading: number
  /** How many show their own words because no model could read them */
  unread: number
  aside: OffPage[]
  /** Messages that ask nothing of the owner */
  quiet: OffPage[]
  /** Replies Sky sent by itself today */
  handled: { key: string; at: string; line: NeedSentence; why: string }[]
  /** When Sky last looked at the conversations; null before the first look */
  checked: string | null
  /** Sky is looking at them right now, so the list can change within seconds */
  looking: boolean
  /** What the last look could not read, in words that name it */
  failed: { source: string; says: string; href?: string }[]
  /** The last day whose promises Sky has read; null without any summary */
  promisesThrough: string | null
}
