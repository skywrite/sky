/**
 * A week plan as text: the body the planning dialog shows for review, the file it becomes, and
 * what a week.md that already exists means for it. The format is week.md's own — a summary,
 * the numbered priorities, the goals under Professional and Personal, each line with its WHY —
 * so the terminal's `week:plan`, the week page and the check-in all read the result unchanged.
 */

import { buildWeekFrontmatter } from '#commands/all/week/lib/weekMarkdown.ts'
import type { Week } from '#universal/dates/nbdt/mod.ts'
import { type ChosenGoal, type ComposedPlan, PLAN_CATEGORIES, type PlanPriority } from './types.ts'

/** Where quick additions to a week land: the heading the week page's capture writes under. */
const TODO_HEADING = '### To do'

/** One line of plain text: no line breaks, no control characters, no list or WHY marker in front. */
export function planLine(text: string): string {
  return text
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^(?:[-*+]|\d+[.)])\s+(?:\[[ xX]\]\s+)?/, '')
    .replace(/^why:\s*/i, '')
    .trim()
}

/** The plan opens as Markdown, where raw HTML could hide a line or become active markup. */
export function hasMarkup(text: string): boolean {
  return /<(?:\/?[a-z][\w:-]*(?:\s|\/?>)|!--|!\[CDATA\[|\?|![a-z])/i.test(text)
}

function withWhy(marker: string, indent: string, line: PlanPriority): string[] {
  const text = planLine(line.text)
  const why = planLine(line.why)
  return why ? [`${marker} ${text}`, `${indent}- WHY: ${why}`] : [`${marker} ${text}`]
}

/** The body from `## Summary` on, exactly as the person chose it. Both goal headings always appear. */
export function renderPlanBody(plan: { summary: string; priorities: PlanPriority[]; goals: ChosenGoal[] }): string {
  const summary = plan.summary.replace(/\s+/g, ' ').trim()
  const lines = ['## Summary', '', ...(summary ? [summary, ''] : []), '## Priorities', '']
  plan.priorities.forEach((priority, index) => lines.push(...withWhy(`${index + 1}.`, '   ', priority)))
  if (plan.priorities.length) lines.push('')
  lines.push('## Goals')
  for (const category of PLAN_CATEGORIES) {
    lines.push('', `### ${category}`, '')
    for (const goal of plan.goals.filter((g) => g.category === category)) lines.push(...withWhy('-', '  ', goal))
  }
  return lines.join('\n').trimEnd()
}

/** A reviewed body keeps its words; only line endings and the space around it are settled. */
export function cleanPlanBody(body: string): string {
  return body.replace(/\r\n?/g, '\n').trim()
}

/** A body is still a plan while it has the two lists the week page and the check-in read. */
export function isPlanBody(body: string): boolean {
  return /^## Priorities\s*$/m.test(body) && /^## Goals\s*$/m.test(body)
}

interface Parts {
  /** The frontmatter block with its fences; empty when the file has none. */
  frontmatter: string
  lines: string[]
}

function parts(md: string): Parts {
  const text = md.replace(/\r\n?/g, '\n')
  const fence = text.match(/^---\n[\s\S]*?\n---[ \t]*(?:\n|$)/)
  return { frontmatter: fence?.[0] ?? '', lines: text.slice(fence?.[0].length ?? 0).split('\n') }
}

/** The lines under `### To do`, where the section ends at the next heading. */
function todoRange(lines: string[]): { start: number; end: number } | null {
  const start = lines.findIndex((line) => line.trim() === TODO_HEADING)
  if (start < 0) return null
  let end = lines.findIndex((line, index) => index > start && /^#{1,3}\s/.test(line))
  if (end < 0) end = lines.length
  return { start, end }
}

/**
 * Whether a week.md holds a written plan. A file that only carries quick additions — the
 * heading, `## Goals`, and lines under `### To do` — is not one yet: the week can still be planned,
 * and those lines ride into the plan. Anything else a person or a command wrote makes it a plan.
 */
export function isWrittenPlan(md: string): boolean {
  const { lines } = parts(md)
  const todo = todoRange(lines)
  return lines.some((line, index) => {
    if (!line.trim()) return false
    if (todo && index >= todo.start && index < todo.end) return false
    return !line.startsWith('# ') && !/^## Goals\s*$/.test(line)
  })
}

/** The quick additions of a week.md, exactly as they stand, without the blank lines around them. */
export function todoLines(md: string): string[] {
  const { lines } = parts(md)
  const todo = todoRange(lines)
  if (!todo) return []
  const section = lines.slice(todo.start + 1, todo.end)
  while (section.length && !section[0].trim()) section.shift()
  while (section.length && !section.at(-1)!.trim()) section.pop()
  return section
}

/** The body with the week's quick additions kept at the end of its goals. */
function withTodo(body: string, todo: string[]): string {
  if (!todo.length) return body
  const lines = body.split('\n')
  const goals = lines.findIndex((line) => /^## Goals\s*$/.test(line))
  if (goals < 0) return [body, '', '## Goals', '', TODO_HEADING, '', ...todo].join('\n')
  const own = todoRange(lines)
  if (own) {
    let at = own.end
    while (at > own.start + 1 && !lines[at - 1].trim()) at--
    lines.splice(at, 0, ...todo)
    return lines.join('\n')
  }
  let end = lines.findIndex((line, index) => index > goals && /^#{1,2}\s/.test(line))
  if (end < 0) end = lines.length
  while (end > goals + 1 && !lines[end - 1].trim()) end--
  lines.splice(end, 0, '', TODO_HEADING, '', ...todo)
  return lines.join('\n')
}

/**
 * The week.md a reviewed plan becomes. The dates are code-owned facts. When the week already
 * holds quick additions, they are kept under the goals and the file keeps the day it was created.
 */
export function renderPlanFile(week: Week, todayYmd: string, plan: ComposedPlan, existing?: string): string {
  const summary = planLine(plan.summaryLine) || `Week plan for ${week.toString()}`
  let frontmatter = buildWeekFrontmatter(todayYmd, summary)
  const created = existing && parts(existing).frontmatter.match(/^created:\s*(\d{4}-\d{2}-\d{2})\s*$/m)?.[1]
  if (created) frontmatter = frontmatter.replace(`created: ${todayYmd}`, `created: ${created}`)
  const body = withTodo(cleanPlanBody(plan.body), existing ? todoLines(existing) : [])
  return `${frontmatter}\n# ${week.toString()}: Week Plan\n\n${body}\n`
}
