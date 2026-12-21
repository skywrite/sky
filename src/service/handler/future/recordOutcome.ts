import { readFile } from 'node:fs/promises'
import * as path from 'node:path'
import { isMap, parseDocument } from 'yaml'
import { z } from 'zod'
import { withMarkdownWrite } from '#lib/nbfs/withMarkdownWrite.ts'
import { atomicWrite, notebookFile } from '#lib/outbox/files.ts'
import DecisionDocument from '#shared/models/Decision/mod.ts'
import { markdownHeadings } from '#shared/models/Markdown/util/headings.ts'
import { decisionRevision, type FutureStore, YmdSchema } from './store.ts'
import { FutureError } from './types.ts'

const Outcome = z.object({
  revision: z.string().length(64),
  date: YmdSchema,
  actual: z.string().trim().min(1, 'Describe what happened.').max(4000),
  learned: z.string().trim().max(4000),
  lesson: z.string().trim().max(4000),
})

/** Each review is a dated addition. Keep the record and every previous observation intact. */
export async function recordOutcome(store: FutureStore, name: string, body: unknown) {
  const input = Outcome.parse(body)
  const { decision, today } = await store.decision(name)
  if (decision.state === 'open' || !decision.since)
    throw new FutureError('Mark this decision as decided before reviewing the result.')
  if (input.date < decision.since || input.date > today)
    throw new FutureError(`Choose a date between ${decision.since} and ${today} for “${decision.title}”.`)
  const file = await notebookFile(path.join(store.dirs.root, 'decisions'), path.relative('decisions', decision.file))
  const changed = () =>
    new FutureError(
      `“${decision.title}” changed. Nothing was saved. Review the current decision before adding your outcome.`,
      409,
    )
  return withMarkdownWrite(file, async () => {
    const current = await readFile(file, 'utf8')
    const doc = DecisionDocument.fromMarkdown(current)
    if (doc.isPending || decisionRevision(doc) !== input.revision || doc.yamlError) throw changed()
    const front = /^\uFEFF?---[ \t]*\r?\n([\s\S]*?)^---[ \t]*(?:\r?\n|$)/m.exec(current)
    const yaml = parseDocument(front?.[1] ?? '')
    if (!front || front.index !== 0 || yaml.errors.length || !isMap(yaml.contents)) throw changed()
    yaml.set('updated', today)
    const lines = current.slice(front[0].length).split(/\r?\n/)
    const headings = markdownHeadings(lines).filter((h) => h.level === 2)
    const at = headings.findIndex((h) => h.text.toLowerCase() === 'outcome')
    const end = at < 0 ? lines.length : (headings[at + 1]?.line ?? lines.length)
    const paragraph = (value: string) => value.replace(/\r?\n/g, ' ').trim()
    lines.splice(
      end,
      0,
      ...(at < 0 ? ['', '## Outcome'] : []),
      '',
      `### ${input.date}`,
      '',
      paragraph(input.actual),
      ...(input.learned ? ['', `What I learned about my assumptions — ${paragraph(input.learned)}`] : []),
      ...(input.lesson ? ['', `Next time — ${paragraph(input.lesson)}`] : []),
      '',
    )
    const text = [
      front[0].startsWith('\uFEFF') ? '\uFEFF---' : '---',
      yaml.toString({ lineWidth: 0 }).trimEnd(),
      '---',
      ...lines,
    ]
      .join('\n')
      .replace(/\r?\n/g, front[0].includes('\r') ? '\r\n' : '\n')
    if ((await readFile(file, 'utf8')) !== current) throw changed()
    await atomicWrite(file, text)
    store.notebook()?.decisions.set(file, text)
    return { saved: true }
  })
}
