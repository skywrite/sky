import type { PlainDate, Week } from '#universal/dates/nbdt/mod.ts'

/** The two lives a week plan keeps apart; the headings week.md has always had. */
export type PlanCategory = 'Professional' | 'Personal'
export const PLAN_CATEGORIES: readonly PlanCategory[] = ['Professional', 'Personal']

/** A line of the standing order: what matters most, carried from week to week. */
export interface PlanPriority {
  text: string
  /** One sentence of reason; empty when the person added the line and gave none. */
  why: string
}

export interface ProposedPriority extends PlanPriority {
  /** `kept` from the last plan that exists, `new` from Sky. */
  origin: 'kept' | 'new'
}

export interface ProposedGoal {
  category: PlanCategory
  text: string
  /** Two to four words on why the goal is on the list. */
  stamp: string
  why: string
  /** Sky would keep it this week. */
  pick: boolean
}

export interface WeekProposal {
  priorities: ProposedPriority[]
  /** Lines of the last stack Sky left out, each with the reason. */
  dropped: PlanPriority[]
  goals: ProposedGoal[]
}

export interface ProposeInput {
  /** What the person wants weighed: travel, a deadline, something to keep light. */
  direction?: string
  /** Priorities the person has confirmed; a rethink proposes goals against them and leaves them alone. */
  priorities?: PlanPriority[]
}

export interface ProposeResult {
  proposal: WeekProposal
  /** What Sky read, one plain line per kind of source. */
  read: string[]
  /** The week whose plan the stack came from, `2026-W37`; null when there is no earlier plan. */
  stackFrom: string | null
}

export interface ChosenGoal {
  category: PlanCategory
  text: string
  why: string
  /** Typed by the person: its wording is tidied when the plan is written. */
  own: boolean
}

export interface ComposeInput {
  priorities: PlanPriority[]
  goals: ChosenGoal[]
  direction?: string
}

/** The plan as it will be saved: the frontmatter's one line, and the file's body from `## Summary` on. */
export interface ComposedPlan {
  summaryLine: string
  body: string
}

export interface ReviseInput {
  plan: ComposedPlan
  /** What the person asked to change. */
  feedback: string
}

/** Stages advance only when the underlying work advances, never on a UI timer. */
export interface PlanProgress {
  stage: 'context' | 'thinking' | 'writing' | 'saving'
  documents?: number
}
export type PlanProgressReporter = (progress: PlanProgress) => void

/** The model's part of planning a week. Nothing here writes a notebook file. */
export interface WeekPlanning {
  propose(week: Week, today: PlainDate, input: ProposeInput, progress?: PlanProgressReporter): Promise<ProposeResult>
  compose(week: Week, today: PlainDate, input: ComposeInput, progress?: PlanProgressReporter): Promise<ComposedPlan>
  revise(week: Week, today: PlainDate, input: ReviseInput, progress?: PlanProgressReporter): Promise<ComposedPlan>
}

export class WeekPlanError extends Error {
  constructor(
    message: string,
    readonly status: 400 | 404 | 409 = 409,
  ) {
    super(message)
  }
}
