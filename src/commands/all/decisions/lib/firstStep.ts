/**
 * A decision's first step: the one action that puts a made call in motion. It sits on a day's to-dos as a link to
 * the decision's page. Checking it off marks the decision actioned and logs that on the day; opening it again takes
 * both back. Longer work that follows belongs to whatever tracks it, not to the decision.
 */
import * as path from 'node:path'
import { DIR_DECISIONS, DIR_TIME } from '#config'
import { writeDayItems } from '#lib/nbfs/mod.ts'
import { exists, readTextFile, walk, writeTextFile } from '#shared/fs/mod.ts'
import DecisionDocument from '#shared/models/Decision/mod.ts'
import { dayFile, fetchNow } from '#shared/nbfs/mod.ts'
import { PlainDate, PlainDateTime, ZonedDateTime } from '#universal/dates/nbdt/mod.ts'

const LINK = /\]\(\/future\/decisions\/([A-Za-z0-9][A-Za-z0-9_-]*)\)/

/** The to-do for a first step: its words, linking to the decision's page. */
export function firstStepTodo(step: string, name: string): string {
  return `[${step.replace(/\[/g, '(').replace(/\]/g, ')')}](/future/decisions/${name})`
}

/** The decision a to-do is the first step of, by name; null for any other to-do. */
export function decisionOfStep(raw: string): string | null {
  return LINK.exec(raw)?.[1] ?? null
}

async function findDecision(name: string, decisionsDir: string): Promise<string | null> {
  if (!(await exists(decisionsDir))) return null
  for await (const entry of walk(decisionsDir, { exts: ['.md'], includeDirs: false })) {
    if (path.basename(entry.path, '.md') === name) return entry.path
  }
  return null
}

export type FirstStepChange = 'actioned' | 'reopened' | 'unchanged' | 'missing'

/**
 * The first step was checked off (`done`) or opened again, on `day`. Checking it marks the decision actioned at
 * that day's current time and logs it on the same side of the day as the to-do; opening it again takes both back.
 */
export async function markFirstStep(input: {
  name: string
  done: boolean
  /** The day whose to-do changed, YYYY-MM-DD */
  day: string
  /** The to-do's list, e.g. "Professional Todos" */
  list: string
  now?: ZonedDateTime
  decisionsDir?: string
  timeDir?: string
}): Promise<FirstStepChange> {
  const file = await findDecision(input.name, input.decisionsDir ?? DIR_DECISIONS)
  if (!file) return 'missing'
  const doc = DecisionDocument.fromMarkdown(await readTextFile(file))
  if (doc.isPending || !doc.firstStep) return 'unchanged'
  const timeDir = input.timeDir ?? DIR_TIME
  if (input.done) {
    if (doc.actioned) return 'unchanged'
    // The notebook's own clock, from the notebook the day belongs to; a notebook that has never started a day has none.
    const now = input.now ?? (await fetchNow({ timeDir }).catch(() => new ZonedDateTime()))
    const at =
      input.day === now.plainDateTime.plainDate.ymd
        ? now
        : new ZonedDateTime(new PlainDateTime(`${input.day} ${now.plainDateTime.time}`), now.timezone)
    await writeTextFile(file, doc.markActioned(at).toMarkdown())
    const side = /^(Professional|Personal) /.exec(input.list)?.[1] ?? 'Professional'
    await writeDayItems(
      input.day,
      `${side} Complete`,
      `${at.plainDateTime.time} > decisions/${input.name} -> Actioned | ${doc.summary || input.name}`,
      { timeDir },
    )
    return 'actioned'
  }
  if (!doc.actioned) return 'unchanged'
  await writeTextFile(file, doc.reopenFirstStep().toMarkdown())
  const dayPath = path.join(timeDir, dayFile(new PlainDate(input.day)))
  if (await exists(dayPath)) {
    const text = await readTextFile(dayPath)
    const kept = text.replace(new RegExp(`^- [^\\n]*> decisions/${input.name} -> Actioned \\| [^\\n]*\\n`, 'm'), '')
    if (kept !== text) await writeTextFile(dayPath, kept)
  }
  return 'reopened'
}
