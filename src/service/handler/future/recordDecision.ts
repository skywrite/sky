import { readFile } from 'node:fs/promises'
import * as path from 'node:path'
import { z } from 'zod'
import { decidedText, fileDecision } from '#commands/all/decisions/lib/settle.ts'
import { logDecision } from '#commands/all/decisions/lib/write.ts'
import { missing, notebookFile } from '#lib/outbox/files.ts'
import DecisionDocument from '#shared/models/Decision/mod.ts'
import { fetchNow, readDay } from '#shared/nbfs/mod.ts'
import { PlainDate, PlainDateTime, ZonedDateTime } from '#universal/dates/nbdt/mod.ts'
import { decisionRevision, type FutureStore, YmdSchema } from './store.ts'
import { FutureError, type RecordDecisionResult } from './types.ts'
import type { DecisionWizard } from './wizard.ts'

const RecordInput = z.object({
  revision: z.string().length(64),
  decision: z.string().trim().min(1, 'Say what you decided.').max(4000),
  when: YmdSchema,
  why: z.string().trim().max(4000).default(''),
  inForce: z.boolean().default(false),
  firstStep: z
    .string()
    .trim()
    .min(1, 'Write the first step or uncheck it.')
    .max(500)
    .regex(/^[^\r\n]+$/, 'Keep the first step to one line.')
    .optional(),
})

/** The original Identified line belongs to a Complete list even if the title or wizard answers have changed. */
async function originalCompleteList(doc: DecisionDocument, timeDir: string): Promise<string | undefined> {
  const days = new Set([doc.identified?.plainDateTime.plainDate.ymd, doc.yaml.created])
  for (const day of days) {
    if (typeof day !== 'string' || !YmdSchema.safeParse(day).success) continue
    const original = await readDay(day, timeDir).catch(() => null)
    const list = original?.lists.find(
      ({ title, items }) =>
        title.endsWith(' Complete') &&
        items.some(
          (item) => /^\d{1,2}:\d{2}\s*>\s*decisions\/(.+?)\s+->\s+Identified(?:\s*\||$)/.exec(item)?.[1] === doc.name,
        ),
    )
    if (list) return list.title
  }
}

export async function recordDecision(
  store: FutureStore,
  wizard: DecisionWizard | undefined,
  name: string,
  body: unknown,
): Promise<RecordDecisionResult> {
  const input = RecordInput.parse(body)
  const index = store.notebook()?.decisions
  if (!index) throw new FutureError('Sky is still reading your notebook. Try again shortly.', 503)
  const matches = index
    .getAll()
    .getAllItems()
    .filter(({ path: file }) => path.basename(file, '.md').toLowerCase() === name.toLowerCase())
  if (!matches.length) throw new FutureError(`“${name}” is no longer here. Reload Decisions.`, 404)
  if (matches.length > 1) throw new FutureError(`Multiple files are named “${name}”. Rename one before saving.`, 409)
  const source = matches[0]!.path
  const slug = path.basename(source, '.md')
  const changed = () =>
    new FutureError(
      `“${slug}” changed or was already decided. Nothing was saved. Review its latest file before trying again.`,
      409,
    )
  const { root, timeDir, stateDir, trashDir } = store.dirs
  const decisions = path.join(root, 'decisions')
  const relative = path.relative(decisions, source)
  if (relative.split(path.sep).includes('archived') || !matches[0]!.doc.isPending) throw changed()
  const today = await store.today()
  if (input.when > today.ymd) throw new FutureError('Choose today or the day you made the decision in the past.')
  const day = new PlainDate(input.when)
  const now = await fetchNow({ timeDir }).catch(() => new ZonedDateTime())
  const timezone = await readDay(day, timeDir)
    .then((d) => d.timezone)
    .catch(() => now.timezone)
  const at =
    day.ymd === now.plainDateTime.plainDate.ymd
      ? now
      : new ZonedDateTime(new PlainDateTime(`${day.ymd} 12:00`), timezone)
  const file = path.join(
    decisions,
    input.when.slice(0, 4),
    input.inForce ? DecisionDocument.IN_FORCE_DIR : 'decided',
    input.when.slice(5, 7),
    path.basename(source),
  )
  const record = async (wizardCategory?: 'Personal' | 'Professional') => {
    await notebookFile(decisions, relative)
    const current = await readFile(source, 'utf8')
    const doc = DecisionDocument.fromMarkdown(current)
    if (!doc.isPending || doc.yamlError || doc.yaml.decided || decisionRevision(doc) !== input.revision) throw changed()
    if (input.firstStep && !/^[a-z0-9][a-z0-9_-]*$/i.test(slug))
      throw new FutureError(`“${slug}” cannot be linked to a to-do. Save without a first step or rename the file.`)
    const text = decidedText(current, input, at, today.ymd)
    const category = (await originalCompleteList(doc, timeDir)) ?? `${wizardCategory ?? 'Professional'} Complete`
    await fileDecision(source, current, file, text, trashDir)
    index.delete(source)
    index.set(file, text)
    const { dayItemWarning } = await logDecision(
      {
        name: slug,
        title: (doc.summary || slug).replace(/[\r\n]+/g, ' '),
        decision: input.decision,
        firstStep: input.firstStep,
        now: at,
        recorded: today,
        category,
      },
      timeDir,
      { DIR_BASE: root, DIR_STATE: stateDir },
    )
    return dayItemWarning ? [dayItemWarning] : []
  }
  try {
    const warnings = wizard ? await wizard.recordSeparately(slug, record) : await record()
    return { name: slug, warnings }
  } catch (error) {
    if (missing(error)) throw changed()
    throw error
  }
}
