import * as path from 'node:path'
import { isMap, parseDocument } from 'yaml'
import { DIR_USER_DATA } from '#config'
import { createDayFile } from '#lib/nbfs/createDayFile.ts'
import { withMarkdownWrite } from '#lib/nbfs/withMarkdownWrite.ts'
import { missing, readOptional } from '#lib/outbox/files.ts'
import { defaultTrashDir, trashFile } from '#service/handler/attachments/keep.ts'
import DecisionDocument from '#shared/models/Decision/mod.ts'
import { markdownHeadings } from '#shared/models/Markdown/util/headings.ts'
import type { ZonedDateTime } from '#universal/dates/nbdt/mod.ts'

export class DecisionConflict extends Error {}

/** All three paths (wizard, manual, terminal) publish the made call before retiring the original to Trash. */
export async function fileDecision(
  source: string,
  expected: string,
  destination: string,
  text: string,
  trashDir = defaultTrashDir(DIR_USER_DATA),
): Promise<void> {
  const changed = () =>
    new DecisionConflict(
      `“${path.basename(source)}” changed or was already decided. Nothing was saved. Review its file before trying again.`,
    )
  try {
    await withMarkdownWrite(source, async () => {
      if ((await readOptional(source)) !== expected) throw changed()
      if (!(await createDayFile(destination, text)))
        throw new DecisionConflict(
          `A file already exists at ${destination}. Check that file before saving. Neither file was changed.`,
        )
      try {
        if ((await readOptional(source)) !== expected) throw changed()
        await trashFile(source, trashDir)
      } catch (error) {
        if ((await readOptional(destination)) === text) await trashFile(destination, trashDir)
        throw error
      }
    })
  } catch (error) {
    if (missing(error) && !(await readOptional(source))) throw changed()
    throw error
  }
}

interface Call {
  decision: string
  why?: string
  firstStep?: string
  inForce?: boolean
}

/** Edit just the fields of the call. Keep YAML comments, handwritten sections and any existing decision notes. */
export function decidedText(current: string, input: Call, at: ZonedDateTime, today: string): string {
  const front = /^\uFEFF?---[ \t]*\r?\n([\s\S]*?)^---[ \t]*(?:\r?\n|$)/m.exec(current)
  const yaml = parseDocument(front?.[1] ?? '')
  if (!front || front.index !== 0 || yaml.errors.length || !isMap(yaml.contents))
    throw new DecisionConflict('Check the YAML at the top of this decision’s file before saving.')
  yaml.set('decided', DecisionDocument.formatZonedDateTime(at))
  yaml.set('updated', today)
  yaml.delete('target')
  if (input.inForce) yaml.set('inForce', true)
  if (input.firstStep) yaml.set('firstStep', input.firstStep)
  const lines = current.slice(front[0].length).split(/\r?\n/)
  const sections = markdownHeadings(lines).filter((h) => h.level === 2)
  const heading = sections.find((h) => h.text.toLowerCase() === 'decision')
  const position = heading
    ? heading.line + 1
    : (sections.find((h) => h.text.toLowerCase() === 'outcome')?.line ?? lines.length)
  const call = [input.decision, ...(input.why ? [`Because: ${input.why}`] : [])].join('\n\n')
  let end = position
  while (end < lines.length && lines[end]!.trim() === '') end++
  lines.splice(position, end - position, ...(heading ? [] : ['', '## Decision']), '', call, '')
  const newline = front[0].includes('\r') ? '\r\n' : '\n'
  return [
    front[0].startsWith('\uFEFF') ? '\uFEFF---' : '---',
    yaml.toString({ lineWidth: 0 }).trimEnd(),
    '---',
    ...lines,
  ]
    .join('\n')
    .replace(/\r?\n/g, newline)
}
