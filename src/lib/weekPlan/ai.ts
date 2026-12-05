/**
 * The model's part of planning a week from the week page. Three stateless steps: Sky proposes
 * the week from the notebook, writes the plan from what the person chose, and applies a change
 * the person asks for. Only saving, which lives with the week routes, writes a notebook file.
 *
 * The proposal reads what the terminal's `week:plan` reads, plus open and in-force decisions.
 * Medium reasoning effort keeps proposal latency down when the notebook context is large.
 */

import * as path from 'node:path'
import { Output, streamText } from 'ai'
import { z } from 'zod'
import { formatPlanContext, gatherPlanContext, type PlanContext } from '#commands/all/week/lib/planContext.ts'
import { parsePriorities, type Priority } from '#commands/all/week/lib/weekMarkdown.ts'
import { type ContextFile, readInForceDecisions, readPendingDecisions, tryRead } from '#commands/lib/notebookContext.ts'
import { DIR_TIME } from '#config'
import { aiModel } from '#shared/ai/models.ts'
import { weekDir } from '#shared/nbfs/mod.ts'
import { readPromptFile } from '#shared/prompts/load.ts'
import { renderPromptFile } from '#shared/prompts/render.ts'
import type { PlainDate, Week } from '#universal/dates/nbdt/mod.ts'
import { cleanPlanBody, hasMarkup, isPlanBody, planLine, renderPlanBody } from './document.ts'
import {
  type ChosenGoal,
  type ComposeInput,
  type ComposedPlan,
  type PlanPriority,
  type PlanProgressReporter,
  type ProposeInput,
  type WeekPlanning,
  WeekPlanError,
  type WeekProposal,
} from './types.ts'

const promptFile = (name: string) =>
  new URL(`../../commands/all/week/prompts/${name}.prompt.md`, import.meta.url).pathname

/** How far back the standing order is looked for: a plan older than a year is not a starting point. */
const STACK_WEEKS = 52

// The shapes asked of the model carry no length limits: a line that runs long is trimmed when it
// is cleaned, where a limit in the shape would fail the whole answer after the wait.
const Proposal = z.object({
  priorities: z.array(z.object({ text: z.string(), why: z.string(), origin: z.enum(['kept', 'new']) })),
  dropped: z.array(z.object({ text: z.string(), why: z.string() })),
  goals: z.array(
    z.object({
      category: z.enum(['Professional', 'Personal']),
      text: z.string(),
      stamp: z.string(),
      why: z.string(),
      pick: z.boolean(),
    }),
  ),
})
const Composition = z.object({
  summaryLine: z.string().describe('One plain line naming what this week is about'),
  summary: z.string().describe('Two to four plain sentences: what the week is about and why'),
  tidied: z.array(
    z.object({
      number: z.number().describe('The number of the typed line this rewrites'),
      text: z.string(),
      why: z.string().describe('Empty unless the owner gave a reason'),
    }),
  ),
})
const Revision = z.object({
  summaryLine: z.string(),
  body: z.string().describe('The whole plan body, from "## Summary" to the last goal'),
})

/** Past these a proposal stops being a choice; the instructions ask for far fewer. */
const MAX_PRIORITIES = 8
const MAX_GOALS = 24

async function instructions(name: string): Promise<string> {
  return renderPromptFile(await readPromptFile(promptFile(name)), `${name}.prompt.md`).output
}

async function generate<T>(
  schema: z.ZodType<T>,
  system: string,
  prompt: string,
  progress?: PlanProgressReporter,
): Promise<T> {
  const result = streamText({
    ...aiModel('reasoning', { effort: 'medium' }),
    system,
    prompt,
    output: Output.object({ schema }),
    onError: () => {},
  })
  let receiving = false
  for await (const part of result.fullStream) {
    if (part.type === 'error') throw part.error
    if (!receiving && part.type === 'text-delta') {
      receiving = true
      progress?.({ stage: 'writing' })
    }
  }
  return await result.output
}

/** The standing order to start from: the priorities of the latest plan before this week. */
async function latestStack(week: Week): Promise<{ week: string; priorities: Priority[] } | undefined> {
  let cursor = week.previous()
  for (let i = 0; i < STACK_WEEKS; i++, cursor = cursor.previous()) {
    const md = await tryRead(path.join(DIR_TIME, weekDir(cursor.startInYear), 'week.md'))
    if (md === undefined) continue
    const priorities = parsePriorities(md)
    if (priorities.length) return { week: cursor.toString(), priorities }
  }
  return undefined
}

function stackText(priorities: Array<{ text: string; why: string[] | string }>): string {
  return priorities
    .map((priority, index) => {
      const why = Array.isArray(priority.why) ? priority.why : priority.why ? [`- WHY: ${priority.why}`] : []
      return [`${index + 1}. ${priority.text}`, ...why.map((line) => `   ${line}`)].join('\n')
    })
    .join('\n')
}

/** What the proposer reads, as one message: the ask first, the notebook last. */
export function buildProposePrompt(args: {
  week: Week
  today: PlainDate
  stack?: { week: string; priorities: Priority[] }
  input: ProposeInput
  pending: ContextFile[]
  inForce: ContextFile[]
  context: PlanContext
}): string {
  const { week, today, stack, input, pending, inForce, context } = args
  const sections = [
    `Target: the plan for ${week.toString()} (${week.start.dayShort} ${week.start.ymd} – ${week.end.dayShort} ${week.end.ymd}).`,
    `Today is ${today.dayShort} ${today.ymd}.`,
  ]
  if (input.direction?.trim()) sections.push('', '== DIRECTION FROM THE OWNER ==', input.direction.trim())
  if (input.priorities?.length)
    sections.push(
      '',
      '== PRIORITIES THE OWNER HAS CONFIRMED ==',
      'These are final. Return them unchanged, list nothing as dropped, and propose goals against them.',
      stackText(input.priorities),
    )
  else
    sections.push(
      '',
      `== LAST PLAN'S PRIORITY STACK (${stack ? `written for ${stack.week}` : 'none'}) ==`,
      stack ? stackText(stack.priorities) : '(no earlier plan: propose the stack from the record)',
    )
  const decisions = [
    ...pending.map((file) => `=== OPEN DECISION: ${file.name} ===\n${file.body.trim()}`),
    ...inForce.map((file) => `=== DECISION IN FORCE: ${file.name} ===\n${file.body.trim()}`),
  ]
  sections.push('', '== DECISIONS ==', decisions.join('\n\n') || '(none)')
  sections.push('', '== NOTEBOOK CONTEXT ==', formatPlanContext(context))
  return sections.join('\n')
}

const line = (value: string, limit: number) => {
  const cleaned = planLine(value)
  return hasMarkup(cleaned) ? '' : cleaned.slice(0, limit)
}

/** Model output made safe to show and to save: single lines, no markup, no empty or repeated goals. */
export function cleanProposal(output: z.infer<typeof Proposal>): WeekProposal {
  const seen = new Set<string>()
  const unique = <T extends { text: string }>(items: T[]): T[] =>
    items.filter((item) => {
      const key = item.text.toLowerCase()
      if (!item.text || seen.has(key)) return false
      seen.add(key)
      return true
    })
  const priorities = unique(
    output.priorities.map((p) => ({ text: line(p.text, 160), why: line(p.why, 240), origin: p.origin })),
  ).slice(0, MAX_PRIORITIES)
  const dropped = unique(output.dropped.map((p) => ({ text: line(p.text, 200), why: line(p.why, 200) }))).slice(
    0,
    MAX_PRIORITIES,
  )
  seen.clear()
  const goals = unique(
    output.goals.map((g) => ({
      category: g.category,
      text: line(g.text, 160),
      stamp: line(g.stamp, 48).replace(/[.:]+$/, ''),
      why: line(g.why, 220),
      pick: g.pick,
    })),
  ).slice(0, MAX_GOALS)
  return { priorities, dropped, goals }
}

const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`

/** What was read, in a person's words: one line per kind of source, in the order it weighs. */
export function describeRead(args: {
  context: PlanContext
  pending: number
  inForce: number
  stackFrom?: string
}): string[] {
  const titles = args.context.sections.map((section) => section.title)
  const has = (pattern: RegExp) => titles.filter((title) => pattern.test(title)).length
  const read: string[] = []
  if (has(/^Last week's summary/)) read.push('Last week’s summary')
  const summaries = has(/ — summary$/)
  const dayFiles = has(/ — day\.md \(no summary\)$/)
  if (summaries + dayFiles)
    read.push(
      dayFiles
        ? `${count(summaries + dayFiles, 'day')}: ${count(summaries, 'summary', 'summaries')}, ${dayFiles} read from the day file`
        : `${count(summaries, 'day summary', 'day summaries')}`,
    )
  const journals = has(/ — journal\//)
  if (journals) read.push(count(journals, 'journal entry', 'journal entries'))
  const important = has(/ — most important: /)
  if (important) read.push(count(important, 'Most important task'))
  const goals = has(/^goals\//)
  if (goals) read.push(`Your ${count(goals, 'goal')}`)
  if (args.pending) read.push(`Your ${count(args.pending, 'open decision')}`)
  if (args.inForce) read.push(`${count(args.inForce, 'decision')} still in force`)
  if (has(/^time\//)) read.push('Your schedule, next lists and commitments')
  const week = args.stackFrom?.match(/-W(\d{2})$/)?.[1]
  if (week) read.push(`The last plan you wrote, for week ${Number(week)}`)
  else if (has(/^Last week's plan/)) read.push('Last week’s plan')
  return read
}

/** What the writer reads: the chosen lines only. It sees no notebook, so it cannot add to them. */
export function buildComposePrompt(week: Week, today: PlainDate, input: ComposeInput): string {
  const typed = input.goals.filter((goal) => goal.own)
  const chosen = input.goals.filter((goal) => !goal.own)
  // A reason follows its goal on a line of its own: brackets around it would swallow a bracketed figure.
  const goalLine = (goal: ChosenGoal) =>
    goal.why ? `- [${goal.category}] ${goal.text}\n  - WHY: ${goal.why}` : `- [${goal.category}] ${goal.text}`
  return [
    `The plan is for ${week.toString()} (${week.start.dayShort} ${week.start.ymd} – ${week.end.dayShort} ${week.end.ymd}).`,
    `Today is ${today.dayShort} ${today.ymd}.`,
    '',
    '== PRIORITIES, IN ORDER ==',
    stackText(input.priorities) || '(none)',
    '',
    '== GOALS THE OWNER CHOSE ==',
    chosen.map(goalLine).join('\n') || '(none)',
    '',
    '== LINES THE OWNER TYPED ==',
    typed.map((goal, index) => `${index + 1}. [${goal.category}] ${goal.text}`).join('\n') || '(none)',
    ...(input.direction?.trim() ? ['', '== DIRECTION FROM THE OWNER ==', input.direction.trim()] : []),
  ].join('\n')
}

/** The plan body with the typed lines in their tidied words; every chosen line stays as chosen. */
export function composeBody(input: ComposeInput, output: z.infer<typeof Composition>): ComposedPlan {
  let typed = 0
  const goals = input.goals.map((goal) => {
    if (!goal.own) return goal
    const number = ++typed
    const tidy = output.tidied.find((item) => item.number === number)
    const wording = tidy ? line(tidy.text, 200).replace(/\.$/, '') : ''
    return { ...goal, text: wording || goal.text, why: goal.why || (tidy ? line(tidy.why, 220) : '') }
  })
  const summary = hasMarkup(output.summary) ? '' : output.summary.replace(/\s+/g, ' ').trim()
  return {
    summaryLine: line(output.summaryLine, 160),
    body: renderPlanBody({ summary: summary.slice(0, 1200), priorities: input.priorities, goals }),
  }
}

export function createWeekPlanning(): WeekPlanning {
  return {
    async propose(week, today, input, progress) {
      progress?.({ stage: 'context' })
      const [stack, context, pending, inForce] = await Promise.all([
        latestStack(week),
        gatherPlanContext(week, today),
        readPendingDecisions(),
        readInForceDecisions(),
      ])
      progress?.({ stage: 'thinking', documents: context.sections.length + pending.length + inForce.length })
      const output = await generate(
        Proposal,
        await instructions('propose'),
        buildProposePrompt({ week, today, stack, input, pending, inForce, context }),
        progress,
      )
      const proposal = cleanProposal(output)
      const confirmed: PlanPriority[] | undefined = input.priorities
      return {
        proposal: confirmed?.length
          ? { ...proposal, priorities: confirmed.map((p) => ({ ...p, origin: 'kept' as const })), dropped: [] }
          : proposal,
        read: describeRead({ context, pending: pending.length, inForce: inForce.length, stackFrom: stack?.week }),
        stackFrom: stack?.week ?? null,
      }
    },
    async compose(week, today, input, progress) {
      progress?.({ stage: 'thinking' })
      const output = await generate(
        Composition,
        await instructions('compose'),
        buildComposePrompt(week, today, input),
        progress,
      )
      return composeBody(input, output)
    },
    async revise(week, today, input, progress) {
      progress?.({ stage: 'thinking' })
      const output = await generate(
        Revision,
        await instructions('revise'),
        [
          `The plan is for ${week.toString()}. Today is ${today.dayShort} ${today.ymd}.`,
          '',
          '== WHAT THE OWNER ASKED TO CHANGE ==',
          input.feedback.trim(),
          '',
          '== THE PLAN ==',
          input.plan.body,
        ].join('\n'),
        progress,
      )
      const body = cleanPlanBody(output.body.replace(/^# .*\n+/, ''))
      if (!isPlanBody(body) || hasMarkup(body))
        throw new WeekPlanError(
          'Sky’s rewrite lost part of the plan, so your plan is unchanged. Ask for a smaller change, or edit it directly.',
        )
      return { summaryLine: line(output.summaryLine, 160) || input.plan.summaryLine, body }
    },
  }
}
