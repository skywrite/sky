/**
 * Bring a saved transcript to the current shape: a plain `## Summary`,
 * `## Conversation` before the first message, and speaker headings at H3.
 * Strip legacy model and provider fields from frontmatter. Preserve each
 * message's text and the context log so the reply-thread and resume keys
 * still match. `AI Assistant` becomes Sky, a trailing `(stamp)` moves to
 * the front, and an unstamped speaker name turns bold.
 *
 * The earlier reader treated every H2 under the title as a message, folding
 * the ones that named no speaker into the message before. So the section
 * opens at the first H2, and an H2 that is not a speaker heading stays as
 * written inside the message it belongs to.
 */

import { isDeepStrictEqual } from 'node:util'
import { isMap, parseDocument } from 'yaml'
import {
  atxHeading,
  CONVERSATION_HEADING,
  isConversationHeading,
  legacySpeakerOf,
  markdownLines,
  speakerHeading,
  SUMMARY_HEADING,
  summaryHeadingOf,
} from './shape.ts'

export interface ChatShapeMigration {
  /** The transcript in the current shape; the input itself when nothing changed */
  markdown: string
  /** `current`: already in the shape. `migrated`: rewritten. */
  outcome: 'current' | 'migrated'
  /** Expected message count when speaker headings were converted */
  speakers?: number
}

/** Remove the generated YAML lines while retaining comments and all other fields verbatim. */
function removeLegacyModelFields(yaml: string): string {
  const stripped = yaml.replace(/^(?:provider|model):(?:[ \t][^\r\n]*)?\r?\n/gm, '')
  if (stripped === yaml) return yaml
  try {
    const before = parseDocument(yaml)
    const after = parseDocument(stripped)
    if (before.errors.length > 0 || after.errors.length > 0 || !isMap(before.contents)) return yaml
    const fields = before.toJS() as Record<string, unknown>
    delete fields.provider
    delete fields.model
    return isDeepStrictEqual(fields, after.toJS() ?? {}) ? stripped : yaml
  } catch {
    return yaml
  }
}

export function migrateChatMarkdown(raw: string, userLabel: string): ChatShapeMigration {
  const frontmatter = /^(\uFEFF?---[ \t]*\r?\n)((?:[^\n]*\n)*?)(---[ \t]*(?:\r?\n|$))/.exec(raw)
  const offset = frontmatter?.[0].length ?? 0
  const header = frontmatter ? frontmatter[1]! + removeLegacyModelFields(frontmatter[2]!) + frontmatter[3]! : ''
  const lines = markdownLines(raw.slice(offset))
  const structural = lines.filter((line) => line.structural)
  const conversation = structural.findIndex((line) => isConversationHeading(line.text))
  if (conversation !== -1) {
    const summary = structural.slice(0, conversation).find((line) => summaryHeadingOf(line.text))
    if (summary && summaryHeadingOf(summary.text) !== SUMMARY_HEADING) {
      const start = offset + summary.start
      const markdown =
        header + raw.slice(offset, start) + `## ${SUMMARY_HEADING}` + raw.slice(start + summary.text.length)
      return { markdown, outcome: 'migrated' }
    }
    if (header !== raw.slice(0, offset)) return { markdown: header + raw.slice(offset), outcome: 'migrated' }
    return { markdown: raw, outcome: 'current' }
  }

  const edits: Array<{ start: number; end: number; text: string }> = []
  let speakers = 0
  for (const line of structural) {
    const speaker = legacySpeakerOf(line.text, userLabel)
    if (!speaker) continue
    const ending = raw.slice(offset + line.start, offset + line.end).slice(line.text.length)
    edits.push({
      start: offset + line.start,
      end: offset + line.end,
      text: speakerHeading(speaker.role, speaker.when, userLabel) + ending,
    })
    speakers++
  }

  // The section opens at the first H2; with none, before a trailing context log or at the end.
  const firstH2 = structural.find((line) => atxHeading(line.text)?.level === 2)
  const log = structural.find((line) => /^<!-- (?:CONTEXT-LOG|TURN)\b/.test(line.text))
  const anchor = firstH2 ?? log
  const section = `## ${CONVERSATION_HEADING}\n`
  if (anchor) {
    const at = offset + anchor.start
    const previous = lines[lines.indexOf(anchor) - 1]
    const separator = previous && previous.text.trim() !== '' ? '\n' : ''
    edits.push({ start: at, end: at, text: `${separator}${section}\n` })
  } else {
    const body = raw.slice(offset)
    const separator = body === '' ? '\n' : body.endsWith('\n\n') ? '' : body.endsWith('\n') ? '\n' : '\n\n'
    edits.push({ start: raw.length, end: raw.length, text: `${separator}${section}` })
  }

  // Apply back to front so earlier offsets stay valid; an insertion sorts before a rewrite at the same place.
  edits.sort((a, b) => b.start - a.start || b.end - a.end)
  let markdown = raw
  for (const edit of edits) markdown = markdown.slice(0, edit.start) + edit.text + markdown.slice(edit.end)
  return { markdown: header + markdown.slice(offset), outcome: 'migrated', speakers }
}
