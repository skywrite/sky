import { z } from 'zod'
import type { ZonedDateTime } from '#universal/dates/nbdt/mod.ts'

/** What can happen to something owed. The first step of each is the request or the promise itself. */
export const STEP_KINDS = [
  /** The owner asked for it */
  'asked',
  /** They said they would */
  'promised',
  /** How it is going */
  'news',
  /** They named another day */
  'moved',
  /** They need something from the owner before they can go on */
  'stuck',
  /** The owner asked again */
  'nudged',
  /** It arrived, or they say it is done */
  'delivered',
  /** The owner no longer needs it */
  'dropped',
  /** The owner put it back on the list */
  'back',
] as const
export type StepKind = (typeof STEP_KINDS)[number]

export const Step = z.object({
  kind: z.enum(STEP_KINDS),
  /** `YYYY-MM-DD HH:MM` on the notebook's clock */
  at: z.string(),
  /** Who said it, or null for the owner */
  by: z.string().nullable(),
  /** In the words it was said */
  words: z.string().optional(),
  /** Slack, iMessage, Gmail, Meeting. Absent for what the owner did on the page. */
  source: z.string().optional(),
  /** The conversation it was said in, under the key Needs Response knows it by */
  talk: z.string().optional(),
  /** The saved file that holds it, relative to the notebook */
  file: z.string().optional(),
  /** Slack's own address of the message */
  link: z.string().optional(),
})
export type Step = z.infer<typeof Step>

/** Where a note to them goes. */
export const Place = z.object({
  /** Slack, iMessage, Gmail */
  via: z.string(),
  /** Nobody else reads along */
  oneToOne: z.boolean(),
  target: z.discriminatedUnion('medium', [
    z.object({ medium: z.literal('Slack'), link: z.string() }),
    z.object({ medium: z.literal('Beeper'), account: z.string(), chat: z.string(), network: z.string() }),
    z.object({
      medium: z.literal('Email'),
      account: z.string(),
      thread: z.string(),
      link: z.string(),
      /** The address of the one person who owes it. Others may be in the thread. */
      to: z.string(),
    }),
  ]),
})
export type Place = z.infer<typeof Place>

/** What it costs the owner when it never comes */
export const WEIGHTS = ['high', 'normal', 'low'] as const

export const WAITING_STATES = ['open', 'stuck', 'delivered', 'dropped'] as const
export type WaitingState = (typeof WAITING_STATES)[number]

/** Something a person owes the owner. */
export const WaitingItem = z.object({
  id: z.string(),
  who: z.string(),
  /** The thing itself: "the signed NDA" */
  what: z.string(),
  /** As things stand, with `{who}` for the name: "{who} is sending you the signed NDA." */
  line: z.string(),
  /** The same once it is late or has gone quiet: "{who} hasn’t sent the signed NDA." */
  late: z.string(),
  state: z.enum(WAITING_STATES),
  weight: z.enum(WEIGHTS),
  /** The day that was asked for or agreed, with a time when one was given; null when nobody named one */
  due: z.string().nullable(),
  /** Without a day of its own: the first day it counts as gone quiet. Only the owner sees it. */
  check: z.string().nullable(),
  /** The owner said: nothing before this day */
  hold: z.string().nullable(),
  /** Absent when Sky knows no conversation with them */
  place: Place.optional(),
  steps: z.array(Step).min(1),
  /** Why Sky closed it, when nobody said so */
  why: z.string().optional(),
})
export type WaitingItem = z.infer<typeof WaitingItem>

/** Something the last check could not read, in words that name it. */
export const Unread = z.object({ source: z.string(), says: z.string(), href: z.string().optional() })
export type Unread = z.infer<typeof Unread>

export const isClosed = ({ state }: Pick<WaitingItem, 'state'>): boolean => state === 'delivered' || state === 'dropped'

/** When a step happened, by the clock on the wall, as messages have it. A day still open past midnight counts on. */
export const stampOf = (now: ZonedDateTime): string => now.normalize().plainDateTime.toString().slice(0, 16)

/** When its state last changed: for something closed, when that happened. */
export const lastStep = ({ steps }: Pick<WaitingItem, 'steps'>): Step => steps.at(-1)!
