import type { NeedSentence } from '../../../service/handler/needsYou/types.ts'
import { inPlace } from '../shell/inPlace.ts'

const escaped = (name: string) => name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** A sentence whose names read the way a mention does: bold and blue, and each opens that person's page. */
export function Names({ line, navigate }: { line: NeedSentence; navigate: (path: string) => void }) {
  if (line.names.length === 0) return line.text
  const hrefs = new Map(line.names.map(({ name, href }) => [name, href]))
  // The longest first, so "Jane Doe" is never read as "Jane".
  const names = [...hrefs.keys()].sort((a, b) => b.length - a.length).map(escaped)
  return line.text
    .split(new RegExp(`(?<![\\p{L}\\p{N}])(${names.join('|')})(?![\\p{L}\\p{N}])`, 'u'))
    .map((part, index) => {
      const href = index % 2 === 1 ? hrefs.get(part) : undefined
      if (!href) return part
      return (
        <a
          key={index}
          className="sky-ny-name"
          data-short={part.length <= 24 || undefined}
          href={href}
          title={`Open ${part}’s page`}
          onClick={(event) => {
            // The name is on a row that opens something else.
            event.stopPropagation()
            inPlace(event, () => navigate(href))
          }}
        >
          {part}
        </a>
      )
    })
}
