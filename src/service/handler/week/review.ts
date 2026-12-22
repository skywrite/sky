import * as path from 'node:path'
import { Marked, type Token } from 'marked'
import { parseSummaryContext } from '#commands/all/summary/lib/contextRecord.ts'
import type { WeekSummaryEntry } from '#commands/all/summary/lib/gatherWeekSummaries.ts'
import { slackEmojiExtension } from '#lib/emoji/mod.ts'
import splitYamlMarkdown from '#shared/models/Markdown/util/splitYamlMarkdown.ts'
import { dayDir, toTimeRef, weekDir } from '#shared/nbfs/mod.ts'
import type { Week } from '#universal/dates/nbdt/mod.ts'
import { parseDaySummary } from '../day/summary.ts'
import { passage, section, takeLabel, textOf } from '../summaryMarkdown.ts'

interface Story {
  title: string
  html: string
  dates: string[]
}

interface Goal {
  title: string
  result: string
  evidence: string
  actual: number | null
  target: number | null
  revised: number | null
  unit: string
  dates: string[]
}

interface Change {
  title: string
  before: string
  after: string
  reason: string
  dates: string[]
}

interface DayHighlight {
  date: string
  included: boolean
  title: string
  html: string
  moments: Array<{ title: string; html: string }>
}

export interface WeekReview {
  openingHtml: string
  accomplishments: Story[]
  goals: Goal[]
  goalsHtml: string
  changes: Change[]
  changesHtml: string
  days: DayHighlight[]
  documentHtml: string | null
}

const lexer = new Marked().use(slackEmojiExtension())

function subsections(tokens: Token[]) {
  const groups: Array<{ title: string; body: Token[] }> = []
  for (const token of tokens) {
    if (token.type === 'heading' && token.depth === 3) groups.push({ title: textOf(token.text), body: [] })
    else groups.at(-1)?.body.push(token)
  }
  return groups
}

function tableRows(tokens: Token[], headers: string[]): Array<Record<string, string>> {
  for (const token of tokens) {
    if (token.type !== 'table') continue
    const keys = token.header.map((cell) => textOf(cell.text).toLowerCase())
    if (!headers.every((key) => keys.includes(key))) continue
    return token.rows.map((row) =>
      Object.fromEntries(row.map((cell, index) => [keys[index], textOf(cell.text).replace(/^[-–—]$/, '')])),
    )
  }
  return []
}

function quantity(value: string | undefined): number | null {
  if (!value || !/^(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d+)?$/.test(value)) return null
  const number = Number(value.replaceAll(',', ''))
  return Number.isFinite(number) ? number : null
}

/** The saved weekly is authoritative. Older weeklies can use their original daily inputs for the day strip. */
export function parseWeekReview(content: string, file: string, week: Week, dailies: WeekSummaryEntry[]): WeekReview {
  const { body, record } = parseSummaryContext(content.replaceAll('\r\n', '\n'))
  const { markdown } = splitYamlMarkdown(body)
  const tokens = lexer.lexer(markdown.replace(/<!--[\s\S]*?-->/g, '').trim())
  const part = (name: string) => section(tokens, name) ?? []
  const html = (part: Token[]) => passage(part, file, false).html
  const daily = new Map(dailies.map((item) => [item.date.ymd, item]))
  const savedDays = new Map<string, { title: string; html: string }>()
  for (const group of subsections(part('daily highlights'))) {
    const match = /^(\d{4}-\d{2}-\d{2})\s*(?:[—–:|-]\s*)?(.*)$/.exec(group.title)
    if (match) savedDays.set(match[1], { title: match[2], html: html(group.body) })
  }

  const captured = record?.scope === 'week' ? new Set<string>() : null
  for (const item of record?.kept ?? []) {
    if (!captured || item.kind !== 'daily-summary') continue
    try {
      captured.add(toTimeRef(item.path))
    } catch {
      // A custom time-root path can still match the file in the current layout.
      captured.add(item.path)
    }
  }
  const directory = weekDir(week.startInYear)
  const days: DayHighlight[] = week.days.map((date) => {
    const id = date.ymd
    const saved = savedDays.get(id)
    const entry = daily.get(id)
    const dailyFile = path.posix.join(
      path.posix.dirname(file),
      path.posix.relative(directory, dayDir(date)),
      'summary.md',
    )
    const included = captured
      ? captured.has(`${id}/summary.md`) || captured.has(dailyFile) || (entry !== undefined && captured.has(entry.path))
      : Boolean(saved || (savedDays.size === 0 && entry))
    const day = { date: id, included, title: '', html: '', moments: [] }
    if (!included) return day
    if (saved) return { ...day, ...saved }
    if (!entry) return day
    const old = parseDaySummary(entry.body, dailyFile)
    return {
      ...day,
      title: old.headline ?? '',
      html: old.moments.length ? '' : old.opening.html,
      moments: old.moments.slice(0, 3).map((moment) => ({ title: moment.title, html: moment.html })),
    }
  })
  const datesIn = (value = '') => {
    const dates = new Set<string>(value.match(/\b\d{4}-\d{2}-\d{2}\b/g) ?? [])
    return days.filter((day) => day.included && dates.has(day.date)).map((day) => day.date)
  }

  const big = part('big accomplishments')
  const moved = part('what moved forward')
  const accomplishments = subsections(big.length ? big : moved).map(({ title, body }) => {
    const dates = datesIn(takeLabel(body, 'Days', tokens.links) ?? '')
    return { title, dates, html: html(body) }
  })
  const plan = part('against the plan')
  const goals = tableRows(plan, ['goal', 'result'])
    .filter((row) => row.goal)
    .map((row) => ({
      title: row.goal,
      result: row.result,
      actual: quantity(row.actual),
      target: quantity(row.target),
      revised: quantity(row['revised target']),
      unit: row.unit ?? '',
      evidence: row.evidence ?? '',
      dates: datesIn(row.days),
    }))
  const changed = part('what changed')
  const changes = tableRows(changed, ['change', 'before', 'after'])
    .filter((row) => row.change)
    .map((row) => ({
      title: row.change,
      before: row.before,
      after: row.after,
      reason: row.reason ?? '',
      dates: datesIn(row.days),
    }))
  const drift = plan.filter((token) => token.type === 'paragraph' && /^plan drift:/i.test(textOf(token.text)))
  const glance = part('week at a glance')
  const known =
    [big, moved, plan, changed, glance].some((tokens) => tokens.length) ||
    savedDays.size > 0 ||
    section(tokens, 'open loops') !== null
  return {
    openingHtml:
      accomplishments.length && big.length
        ? ''
        : html(glance) || (!accomplishments.length ? html(big.length ? big : moved) : ''),
    accomplishments,
    goals,
    goalsHtml: goals.length
      ? ''
      : html(plan.filter((token) => token.type === 'list' || (token.type === 'table' && token.rows.length > 0))),
    changes,
    changesHtml: changes.length ? '' : html(changed.length ? changed : drift),
    days,
    documentHtml: known ? null : html(tokens),
  }
}
