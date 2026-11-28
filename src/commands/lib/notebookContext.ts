/**
 * Direct-path readers for assembling AI context from the notebook.
 *
 * Shared by the gathers that feed drafting/question prompts (week:plan,
 * journal:new --ai). These read exactly the named files — no store build,
 * no query, no scoring. Missing or unreadable files are skipped silently:
 * a sparse notebook just yields fewer sections.
 */
import { readdir } from 'node:fs/promises'
import * as path from 'node:path'
import { DIR_DECISIONS, DIR_GOALS, DIR_TIME } from '#config'
import { MI_FILE } from '#lib/mostImportant/paths.ts'
import { exists, readTextFile, walk } from '#shared/fs/mod.ts'
import DecisionDocument from '#shared/models/Decision/mod.ts'
import { activeGoalsDir } from '#shared/models/Goal/mod.ts'
import stripHtmlComments from '#shared/models/Markdown/Document/_stripHtmlComments.ts'
import { Document } from '#shared/models/Markdown/mod.ts'
import { dayAIChatsDir, dayDir } from '#shared/nbfs/mod.ts'
import type { PlainDate } from '#universal/dates/nbdt/mod.ts'

/** Both the legacy MI ordinals and creation-timestamp names identify daily priorities. */
export { MI_FILE }

/** One titled block of assembled context. */
export interface ContextSection {
  title: string
  body: string
}

/** A notebook file read for context: name is the basename, path is absolute. */
export interface ContextFile {
  name: string
  path: string
  body: string
}

export async function tryRead(filePath: string): Promise<string | undefined> {
  try {
    return await readTextFile(filePath)
  } catch {
    return undefined
  }
}

export async function tryList(dir: string): Promise<string[]> {
  try {
    return (await readdir(dir)).sort()
  } catch {
    return []
  }
}

async function readMatching(dir: string, match: (name: string) => boolean): Promise<ContextFile[]> {
  const files: ContextFile[] = []
  for (const name of (await tryList(dir)).filter(match)) {
    const filePath = path.join(dir, name)
    const body = await tryRead(filePath)
    if (body !== undefined) files.push({ name, path: filePath, body })
  }
  return files
}

/**
 * Every goal being pursued: goals/active/*.md, one goal per file, plus an
 * older notebook's whole-category files directly under goals/.
 */
export async function readGoals(): Promise<ContextFile[]> {
  const isMarkdown = (f: string) => f.endsWith('.md')
  return [
    ...(await readMatching(activeGoalsDir(DIR_GOALS), isMarkdown)),
    ...(await readMatching(DIR_GOALS, isMarkdown)),
  ]
}

/** Standing planning files at the top of time/: commitments.md, next-*.md, schedule-*.md. */
export const PLANNING_FILE = /^(commitments|next-|schedule-).*\.md$/

/** The standing planning files — the deferred/scheduled backlog that outlives any one week. */
export async function readPlanningFiles(): Promise<ContextFile[]> {
  return readMatching(DIR_TIME, (f) => PLANNING_FILE.test(f))
}

/** A day's journal entries: time/<day>/journal/*.md. */
export async function readDayJournals(day: PlainDate): Promise<ContextFile[]> {
  return readMatching(path.join(DIR_TIME, dayDir(day), 'journal'), (f) => f.endsWith('.md'))
}

/** A day's accepted MIs. An interrupted save is repaired by its retry, not suggested as committed work. */
export async function readDayMostImportant(day: PlainDate, timeDir = DIR_TIME): Promise<ContextFile[]> {
  const files = await readMatching(path.join(timeDir, dayDir(day), 'most-important'), (f) => MI_FILE.test(f))
  return files.filter((file) => Document.fromMarkdown(file.body).yaml['creationLinked'] !== false)
}

/** A day's AI chats: every .md in its chats folder. The conversation rides;
 * machine HTML comments (e.g. the CONTEXT-LOG turn record) are stripped. */
export async function readDayChats(day: PlainDate): Promise<ContextFile[]> {
  const files = await readMatching(path.join(DIR_TIME, dayAIChatsDir(day)), (f) => f.endsWith('.md'))
  return files.map((f) => ({ ...f, body: stripHtmlComments(f.body) }))
}

/** Pending decisions: every .md under a decisions/<year>/pending/ directory. */
export async function readPendingDecisions(): Promise<ContextFile[]> {
  if (!(await exists(DIR_DECISIONS))) return []
  const pendingSegment = `${path.sep}pending${path.sep}`
  const found: string[] = []
  for await (const entry of walk(DIR_DECISIONS, { exts: ['.md'], includeDirs: false })) {
    if (entry.path.includes(pendingSegment)) found.push(entry.path)
  }
  found.sort()
  const files: ContextFile[] = []
  for (const filePath of found) {
    const body = await tryRead(filePath)
    if (body !== undefined) files.push({ name: path.basename(filePath), path: filePath, body })
  }
  return files
}

/**
 * Decisions in force: every decision file whose frontmatter says `inForce: true`.
 * The flag decides it, wherever the file sits.
 */
export async function readInForceDecisions(): Promise<ContextFile[]> {
  if (!(await exists(DIR_DECISIONS))) return []
  const found: string[] = []
  for await (const entry of walk(DIR_DECISIONS, { exts: ['.md'], includeDirs: false })) found.push(entry.path)
  found.sort()
  const files: ContextFile[] = []
  for (const filePath of found) {
    const body = await tryRead(filePath)
    if (body !== undefined && DecisionDocument.fromMarkdown(body).inForce) {
      files.push({ name: path.basename(filePath), path: filePath, body })
    }
  }
  return files
}

/**
 * Decisions made in the last DecisionDocument.RECENTLY_DECIDED_DAYS days, and any whose first step is not done yet,
 * that are not in force: calls whose follow-through is still open. An archived decision is done with; one in force is
 * read by readInForceDecisions.
 */
export async function readRecentlyDecided(today: PlainDate): Promise<ContextFile[]> {
  if (!(await exists(DIR_DECISIONS))) return []
  const since = today.addDays(-DecisionDocument.RECENTLY_DECIDED_DAYS).ymd
  const archived = `${path.sep}archived${path.sep}`
  const found: string[] = []
  for await (const entry of walk(DIR_DECISIONS, { exts: ['.md'], includeDirs: false })) {
    if (!entry.path.includes(archived)) found.push(entry.path)
  }
  found.sort()
  const files: ContextFile[] = []
  for (const filePath of found) {
    const body = await tryRead(filePath)
    if (body === undefined) continue
    const decision = DecisionDocument.fromMarkdown(body)
    const day = decision.decided?.plainDateTime.plainDate.ymd
    if (!decision.inForce && (decision.awaitingFirstStep || (day !== undefined && day >= since))) {
      files.push({ name: path.basename(filePath), path: filePath, body })
    }
  }
  return files
}

/**
 * A day's best available narration: summary.md when it has content, else
 * day.md. The summary tells what the day amounted to; the day file is the
 * raw ledger of commitments, todos, and completions (captures record every
 * message there one line each). Returns undefined when neither exists.
 */
export async function readDayNarration(
  day: PlainDate,
): Promise<(ContextFile & { kind: 'summary' | 'day' }) | undefined> {
  const dd = path.join(DIR_TIME, dayDir(day))
  const summaryPath = path.join(dd, 'summary.md')
  const summary = await tryRead(summaryPath)
  if (summary?.trim()) return { kind: 'summary', name: 'summary.md', path: summaryPath, body: summary }
  const dayPath = path.join(dd, 'day.md')
  const dayBody = await tryRead(dayPath)
  if (dayBody === undefined) return undefined
  return { kind: 'day', name: 'day.md', path: dayPath, body: dayBody }
}

/** Render sections in the `<<< title >>>` block format the gathers share. */
export function formatSections(sections: ContextSection[]): string {
  return sections.map((s) => `<<< ${s.title} >>>\n${s.body}`).join('\n\n')
}
