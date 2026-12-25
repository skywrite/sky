import type { Document } from '#shared/models/Markdown/mod.ts'

// A short topic can also be a substring of an unrelated word. Treat punctuation, including the
// separators in filenames, channel names and hierarchical tags, as word boundaries.
export function topicWords(topic: string) {
  return [...new Set(topic.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [])]
}

export function topicMatcher(topic: string) {
  const words = topicWords(topic).map((word) => new RegExp('(?:^|[^\\p{L}\\p{N}])' + word + '(?![\\p{L}\\p{N}])', 'iu'))
  return (...fields: string[]) => words.length > 0 && words.every((word) => fields.some((field) => word.test(field)))
}

function values(value: unknown): string {
  if (typeof value === 'string' || typeof value === 'number') return String(value)
  if (!value || typeof value !== 'object') return ''
  return Object.values(value).map(values).join(' ')
}

// Keep the machine's directory names and YAML keys out of topic matches.
export function topicFields(doc: Document, path: string) {
  const filename = path.slice(path.lastIndexOf('/') + 1).replace(/\.md$/i, '')
  const project = /\/projects\/(?:open\/|closed\/)?([^/]+)\//.exec(path)?.[1] ?? ''
  return [filename, project, values(doc.yaml), doc.markdown]
}
