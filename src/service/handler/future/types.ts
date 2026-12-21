import type { DecidingAnswers } from '#lib/decisionWizard/answers.ts'
import type { DecidingPlan } from '#lib/decisionWizard/plan.ts'
import type { WizardSummary } from '#lib/decisionWizard/session.ts'

/** What the Future screen reads: each active goal, where it stands, what is tied to it, and the goals that ended. */

/** How a goal ended; the folder its file sits in */
export type FutureEnding = 'reached' | 'missed' | 'dropped'

/** A goal named from another goal */
export interface FutureGoalTie {
  name: string
  title: string
}

/** A decision tied to a goal by its `rel:` */
export interface FutureDecisionTie {
  name: string
  title: string
  /** Notebook-relative path of the decision's file */
  file: string
  /** The day it was made, or the day it came up while it is still open */
  since: string | null
}

/** A decision as the Decisions list shows it */
export interface FutureDecision extends FutureDecisionTie {
  state: 'open' | 'inForce' | 'decided'
  /** A direct save or outcome review must still be for the record the person saw. */
  revision?: string
  /** The day an open decision should be made by, when it has one */
  target: string | null
  /** The active goals it weighs on */
  goals: FutureGoalTie[]
}

/** One section of a decision's record, as its file holds it */
export interface FutureDecisionSection {
  heading: string
  html: string
}

/** A decision as its own page shows it */
export interface FutureDecisionDetail extends FutureDecision {
  /** The situation: the text under the decision's title, as safe HTML */
  contextHtml: string
  /** The rest of its record, section by section; a section with nothing in it is left out */
  sections: FutureDecisionSection[]
  /** Other decisions its `rel:` names */
  decisions: Array<FutureDecisionTie & { state: FutureDecision['state'] }>
  /** The one action that puts the call in motion, when one was set */
  firstStep: string | null
  /** The day that first step was done, YYYY-MM-DD; null until then */
  actioned: string | null
  minutesToAction?: number
}

/**
 * How the options stood against what the person wants, from the decision wizard: the plan Sky wrote and the
 * person's answers. `run` is the wizard run still open on the decision; null once the call was saved, when
 * this is the weighing as it stood that day.
 */
export interface FutureWeighing {
  next?: string
  run: string | null
  /** The call was recorded separately. The wizard's last pick is only a historical leaning. */
  recordedSeparately?: boolean
  plan: DecidingPlan
  answers: DecidingAnswers
}

export interface FutureDecisionView {
  today: string
  decision: FutureDecisionDetail
  /** Null for a decision that never went through the wizard */
  weighing: FutureWeighing | null
}

export interface FutureIdeaTie {
  name: string
  title: string
  file: string
  status: 'draft' | 'exploring' | 'actioned'
}

export interface FutureHabitTie {
  name: string
  title: string
}

/** One recorded day of a goal's number; `day` counts days from the first day drawn */
export interface FuturePoint {
  date: string
  day: number
  value: number
  text: string
}

export interface FutureCheckpoint {
  value: number
  text: string
  date: string
  /** Its day on the chart, when the date falls inside what is drawn */
  day: number | null
  state: 'reached' | 'missed' | 'ahead'
}

/** A goal's number: the tracker it reads, where it started, where it is, and how far it has to go */
export interface FutureNumber {
  tracker: string
  trackerTitle: string
  unit: string
  /** The first day drawn: the goal's start, or the day it was written */
  from: string
  /** The last day read: today, or the day an ended goal ended */
  through: string
  /** How many days the drawing spans, through the goal's date when that is still ahead */
  days: number
  /** The last day read, as a day on the chart */
  endDay: number
  /** The goal date's day on the chart, when the goal has a date after the last day read */
  dueDay: number | null
  points: FuturePoint[]
  first: FuturePoint | null
  latest: FuturePoint | null
  target: number | null
  targetText: string | null
  /** How far the number has moved since the first day, signed, as it is said: "+8 mi" */
  movedText: string | null
  toGoText: string | null
  /** 0 to 1 of the way from the first value to the target */
  progress: number | null
  reached: boolean
}

export interface FutureGoal {
  name: string
  title: string
  category: string
  status: 'active' | FutureEnding
  /** The day an ended goal ended, when its file says */
  ended: string | null
  /** Where an ended goal's number stood that day, as its file says it */
  final: string | null
  /** Notebook-relative path of the goal's file */
  file: string
  /** The goal's own writing */
  bodyHtml: string
  due: string | null
  start: string | null
  daysLeft: number | null
  number: FutureNumber | null
  /** Why a connected number cannot be shown, in plain words */
  numberProblem: string | null
  checkpoints: FutureCheckpoint[]
  serves: FutureGoalTie | null
  smaller: FutureGoalTie[]
  inForce: FutureDecisionTie[]
  toDecide: FutureDecisionTie[]
  decided: FutureDecisionTie[]
  habits: FutureHabitTie[]
  ideas: FutureIdeaTie[]
}

/** A goal that ended, as the list of past goals shows it */
export interface FuturePastGoal {
  name: string
  title: string
  category: string
  status: FutureEnding
  ended: string | null
  final: string | null
}

export interface FutureReport {
  today: string
  review?: DecisionReviewView
  /** The goals being pursued */
  goals: FutureGoal[]
  /** The goals that ended, the latest first */
  past: FuturePastGoal[]
  /** Every decision: the open ones first, then those in force, then the ones made, newest first */
  decisions: FutureDecision[]
  /** Decision wizards that were started and not finished */
  wizards: WizardSummary[]
  /** Decisions in force, each with the goals it serves */
  inForce: Array<FutureDecisionTie & { goals: FutureGoalTie[] }>
}

export interface DecisionSuggestion {
  id: string
  name: string
  revision: string
  decision: string
  when: string
  why: string
  sources: Array<{ file: string; day: string; kind: 'Journal' | 'Message' | 'Meeting' | 'Chat'; quote: string }>
}

export interface DecisionReviewView {
  checking: boolean
  checked: string | null
  error: string | null
  suggestions: DecisionSuggestion[]
}

export interface RecordDecisionResult {
  name: string
  warnings: string[]
}

/** One goal's page, for a goal that is not among the active ones */
export interface FutureGoalView {
  today: string
  goal: FutureGoal
}

export interface FutureMutation {
  name: string
}

export class FutureError extends Error {
  constructor(
    message: string,
    public readonly status: 400 | 404 | 409 | 502 | 503 = 400,
  ) {
    super(message)
  }
}
