import { markdownHeadings } from '#shared/models/Markdown/util/headings.ts'
import splitYamlMarkdown from '#shared/models/Markdown/util/splitYamlMarkdown.ts'
import { normalizeName } from '#shared/models/Store/normalize.ts'
import { handleKey, recordHandleKeys } from '#shared/models/Store/PeopleStore/handles.ts'
import type PersonDocument from './document/mod.ts'
import { PRIORITIES_SECTION } from './format.ts'

/** Keep private hypotheses out of the ordinary fact extractor's baseline. Preserve the original frontmatter. */
export function withoutPriorities(markdown: string): string {
  const { markdown: body } = splitYamlMarkdown(markdown)
  return markdown.slice(0, markdown.length - body.length) + prioritySections(body).other
}

/** A recipient's own section, only when their name, alias or address identifies one profile. */
export function recipientPriorities(recipient: string, people: Iterable<{ doc: PersonDocument }>): string | null {
  const label = normalizeName(recipient)
  if (!label) return null
  const address = label.match(/^(?:"[^"]*"|[^,;<>"\n]*)\s*<([^<>]+)>$/)?.[1] ?? label
  const handle = /^[^\s@<>;,]+@[^\s@<>;,]+\.[^\s@<>;,]+$/.test(address) || /^\+?[\d\s().-]+$/.test(address)
  const key = handle ? handleKey(address) : label
  let match: PersonDocument | undefined
  for (const { doc } of people) {
    const matches = handle
      ? recordHandleKeys(doc.email, doc.phone).includes(key)
      : [...doc.names, doc.alt].some((name) => {
          if (typeof name !== 'string') return false
          const normalized = normalizeName(name)
          return normalized === key || normalized.split(' ')[0] === key
        })
    if (!matches) continue
    if (match) return null
    match = doc
  }
  return match ? prioritySections(match.markdown).priorities || null : null
}

/** Split at actual Markdown headings, keeping nested evidence with its section and fenced examples intact. */
function prioritySections(body: string): { priorities: string; other: string } {
  const lines = body.split(/(?<=\n)/)
  const headings = markdownHeadings(lines.map((line) => line.trimEnd())).filter((heading) => heading.level <= 2)
  const priorities: string[] = []
  let other = ''
  let start = 0
  for (const [index, heading] of headings.entries()) {
    if (heading.level !== 2 || normalizeName(heading.text) !== PRIORITIES_SECTION.toLowerCase()) continue
    const end = headings[index + 1]?.line ?? lines.length
    other += lines.slice(start, heading.line).join('')
    priorities.push(
      lines
        .slice(heading.line + 1, end)
        .join('')
        .trim(),
    )
    start = end
  }
  return { priorities: priorities.filter(Boolean).join('\n\n'), other: other + lines.slice(start).join('') }
}
