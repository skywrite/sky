import { examples, signals, topics, type Idea, type Topic, type SourceNote } from '#lib/agents/outcomes.ts'
import { isAgentPath } from '#shared/config/roots.ts'
import type { Entry } from '../search/notebook.ts'

const kinds = new Set(['goal', 'project', 'decision', 'meeting', 'note', 'day'])
const recentLimit = 250

// Work only from the owner's existing index. Never open a file supplied by a caller
// or send excerpts to an inference provider, a registration or a guest.
export function notebookIdeas(entries: Pick<Entry, 'body' | 'result'>[]): Idea[] {
  const recent = entries
    .filter(
      ({ result: r }) =>
        kinds.has(r.kind) &&
        !isAgentPath(r.relativePath) &&
        !r.relativePath.startsWith('ai/') &&
        r.href.startsWith('/') &&
        !r.href.startsWith('//'),
    )
    .sort((a, b) => (b.result.date ?? '').localeCompare(a.result.date ?? ''))
    .slice(0, recentLimit)
  const matches = new Map<Topic, { sources: SourceNote[]; paths: Set<string>; kinds: Set<string> }>()
  for (const { body, result } of recent) {
    const text = body.slice(0, 4000)
    for (const key of topics) {
      const index = text.search(signals[key])
      if (index < 0 && !signals[key].test(result.title)) continue
      const group = matches.get(key) ?? {
        sources: [] as SourceNote[],
        paths: new Set<string>(),
        kinds: new Set<string>(),
      }
      if (group.paths.has(result.relativePath)) continue
      group.paths.add(result.relativePath)
      group.kinds.add(result.kind)
      matches.set(key, group)
      if (group.sources.length >= 3) continue
      const start = Math.max(0, index - 70)
      group.sources.push({
        title: result.title.slice(0, 120),
        href: result.href,
        excerpt: (start ? '…' : '') + text.slice(start, start + 200) + (text.length > start + 200 ? '…' : ''),
      })
    }
  }
  // Prefer work that recurs across several kinds of records. A lone task is weak evidence of a role.
  return [...matches]
    .filter(([, group]) => group.paths.size > 1)
    .sort(([, a], [, b]) => b.kinds.size - a.kinds.size || b.paths.size - a.paths.size)
    .map(([k, group]) => ({ ...examples[k], sources: group.sources, matches: group.paths.size }))
}
