/**
 * What the planning dialog holds while a week is being planned: Sky's proposal as lines the
 * person can tick, reorder and add to, and the plan written from them. Everything here is plain
 * data and pure functions; the service keeps nothing between steps, so this is the whole draft.
 */

import type { ComposedPlan, ComposeInput, PlanCategory, PlanPriority, ProposeResult } from '#lib/weekPlan/types.ts'
import { moved } from './dragOrder.ts'

export type PlanStep = 'priorities' | 'goals' | 'review'
export const PLAN_STEPS: ReadonlyArray<{ step: PlanStep; label: string }> = [
  { step: 'priorities', label: 'Priorities' },
  { step: 'goals', label: 'Goals' },
  { step: 'review', label: 'Review' },
]

export interface PriorityLine extends PlanPriority {
  id: string
  /** Kept from the last plan, new from Sky, or added by the person. */
  origin: 'kept' | 'new' | 'own'
}

export interface LeftOutLine extends PlanPriority {
  id: string
}

export interface GoalLine {
  id: string
  category: PlanCategory
  text: string
  /** Two to four words on why the goal is on the list. */
  stamp: string
  why: string
  picked: boolean
  /** Typed by the person. */
  own: boolean
}

export interface PlanFlowState {
  version: 1
  step: PlanStep
  /** The lists are on screen: Sky's proposal arrived, or the person chose to plan without it. */
  ready: boolean
  priorities: PriorityLine[]
  /** Lines of the last plan's stack that Sky left out; one tap puts one back. */
  leftOut: LeftOutLine[]
  goals: GoalLine[]
  /** What Sky read, one line per kind of source. */
  read: string[]
  /** The week the stack came from, `2031-W06`; null when there was no earlier plan. */
  stackFrom: string | null
  direction: string
  /** The direction the goals on screen were rethought with. */
  rethought: string
  plan: ComposedPlan | null
  /** The choices the plan on screen was written from; other choices mean writing it again. */
  planFor: string
  /** Counts every line ever added, so an id is never reused within a draft. */
  lines: number
}

export function emptyFlow(): PlanFlowState {
  return {
    version: 1,
    step: 'priorities',
    ready: false,
    priorities: [],
    leftOut: [],
    goals: [],
    read: [],
    stackFrom: null,
    direction: '',
    rethought: '',
    plan: null,
    planFor: '',
    lines: 0,
  }
}

/** A draft kept by the browser, or a fresh one when there is none or it is from another version. */
export function restoreFlow(raw: string | null): PlanFlowState {
  try {
    const saved = JSON.parse(raw ?? 'null') as Partial<PlanFlowState> | null
    if (
      saved?.version === 1 &&
      PLAN_STEPS.some(({ step }) => step === saved.step) &&
      Array.isArray(saved.priorities) &&
      Array.isArray(saved.leftOut) &&
      Array.isArray(saved.goals)
    )
      return { ...emptyFlow(), ...saved }
  } catch {
    /* A draft that does not parse starts over. */
  }
  return emptyFlow()
}

/** Whether a draft holds anything worth continuing. */
export function started(state: PlanFlowState): boolean {
  return state.ready && (state.priorities.length > 0 || state.goals.length > 0 || state.plan !== null)
}

/**
 * Sky's proposal as the lists on screen. A rethink keeps the person's priorities and every goal
 * they typed, and replaces only the goals Sky proposed.
 */
export function withProposal(state: PlanFlowState, result: ProposeResult, rethink: boolean): PlanFlowState {
  let lines = state.lines
  const id = () => `line-${++lines}`
  const proposed: GoalLine[] = result.proposal.goals.map((goal) => ({
    id: id(),
    category: goal.category,
    text: goal.text,
    stamp: goal.stamp,
    why: goal.why,
    picked: goal.pick,
    own: false,
  }))
  const own = state.goals.filter((goal) => goal.own)
  const next: PlanFlowState = {
    ...state,
    ready: true,
    goals: [...proposed, ...own],
    read: result.read,
    rethought: rethink ? state.direction.trim() : '',
    plan: null,
    planFor: '',
  }
  if (!rethink) {
    next.priorities = [
      ...result.proposal.priorities.map((p) => ({ id: id(), text: p.text, why: p.why, origin: p.origin })),
      ...state.priorities.filter((p) => p.origin === 'own'),
    ]
    next.leftOut = result.proposal.dropped.map((p) => ({ id: id(), text: p.text, why: p.why }))
    next.stackFrom = result.stackFrom
    next.step = 'priorities'
  }
  return { ...next, lines }
}

const oneLine = (text: string) => text.replace(/\s+/g, ' ').trim()

export function addPriority(state: PlanFlowState, text: string): PlanFlowState {
  const line = oneLine(text)
  if (!line) return state
  const lines = state.lines + 1
  return {
    ...state,
    lines,
    priorities: [...state.priorities, { id: `line-${lines}`, text: line, why: '', origin: 'own' }],
  }
}

export function renamePriority(state: PlanFlowState, id: string, text: string): PlanFlowState {
  const line = oneLine(text)
  if (!line) return state
  return { ...state, priorities: state.priorities.map((p) => (p.id === id ? { ...p, text: line } : p)) }
}

export function removePriority(state: PlanFlowState, id: string): PlanFlowState {
  return { ...state, priorities: state.priorities.filter((p) => p.id !== id) }
}

/** A priority dragged, or stepped with the arrow keys, to the place `to` in the order. */
export function movePriority(state: PlanFlowState, id: string, to: number): PlanFlowState {
  const from = state.priorities.findIndex((p) => p.id === id)
  if (from < 0 || from === to || to < 0 || to >= state.priorities.length) return state
  return { ...state, priorities: moved(state.priorities, from, to) }
}

/** A line Sky left out goes back to the end of the order, as kept. */
export function restorePriority(state: PlanFlowState, id: string): PlanFlowState {
  const line = state.leftOut.find((p) => p.id === id)
  if (!line) return state
  return {
    ...state,
    leftOut: state.leftOut.filter((p) => p.id !== id),
    priorities: [...state.priorities, { ...line, origin: 'kept' }],
  }
}

export function toggleGoal(state: PlanFlowState, id: string): PlanFlowState {
  return { ...state, goals: state.goals.map((g) => (g.id === id ? { ...g, picked: !g.picked } : g)) }
}

export function addGoal(state: PlanFlowState, category: PlanCategory, text: string): PlanFlowState {
  const line = oneLine(text)
  if (!line) return state
  const lines = state.lines + 1
  return {
    ...state,
    lines,
    goals: [...state.goals, { id: `line-${lines}`, category, text: line, stamp: '', why: '', picked: true, own: true }],
  }
}

export function renameGoal(state: PlanFlowState, id: string, text: string): PlanFlowState {
  const line = oneLine(text)
  if (!line) return state
  const current = state.goals.find((g) => g.id === id)
  if (!current || current.text === line) return state
  return {
    ...state,
    goals: state.goals.map((g) => (g.id === id ? { ...g, text: line, picked: true } : g)),
  }
}

export function removeGoal(state: PlanFlowState, id: string): PlanFlowState {
  return { ...state, goals: state.goals.filter((g) => g.id !== id) }
}

/** A goal dragged, or stepped with the arrow keys, to the place `to` within its category. */
export function moveGoal(state: PlanFlowState, id: string, to: number): PlanFlowState {
  const goal = state.goals.find((g) => g.id === id)
  if (!goal) return state
  const group = state.goals.filter((g) => g.category === goal.category)
  const from = group.findIndex((g) => g.id === id)
  if (from < 0 || from === to || to < 0 || to >= group.length) return state
  const reordered = moved(group, from, to)
  let index = 0
  return {
    ...state,
    goals: state.goals.map((g) => (g.category === goal.category ? reordered[index++] : g)),
  }
}

/** What the plan is written from: the order as it stands, and only the goals that are ticked. */
export function composeInput(state: PlanFlowState): ComposeInput {
  const direction = state.direction.trim()
  return {
    priorities: state.priorities.map((p) => ({ text: p.text, why: p.why })),
    goals: state.goals
      .filter((goal) => goal.picked)
      .map((goal) => ({ category: goal.category, text: goal.text, why: goal.why, own: goal.own })),
    ...(direction ? { direction } : {}),
  }
}

/** Two drafts with the same key would be written into the same plan. */
export function choicesKey(state: PlanFlowState): string {
  return JSON.stringify(composeInput(state))
}

/** `2031-W06` as a person says it: "week 6". */
export function weekWords(id: string | null): string | null {
  const number = id?.match(/-W(\d{2})$/)?.[1]
  return number ? `week ${Number(number)}` : null
}

/** Where a priority came from, in two or three words. */
export function originWords(line: PriorityLine, stackFrom: string | null): string {
  if (line.origin === 'own') return 'Yours'
  if (line.origin === 'new') return 'New'
  const week = weekWords(stackFrom)
  return week ? `Kept from ${week}` : 'Kept'
}
