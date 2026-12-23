import * as path from 'node:path'

const MAX_SUBJECT = 60

/** A file's name as a title: no extension, no date in front, and the dashes a file name carries read as spaces. */
export function titleOfFile(name: string): string {
  const stem = path.basename(name, path.extname(name))
  const words = stem
    // Sky's own files start with the day and the time they were saved.
    .replace(/^\d{4}-\d{2}-\d{2}[_ ](\d{4,6}[_ ])?/, '')
    .replace(/[-_\s]+/g, ' ')
    .trim()
  const title = words || stem.trim() || 'File'
  return title[0]!.toUpperCase() + title.slice(1)
}

/** A made thing's title without the app's name in brackets: the page says where a thing is kept. */
export function titleOfMade(title: string): string {
  return title.replace(/\s*\(Google (?:Docs?|Sheets?|Slides)\)\s*/gi, ' ').trim() || title
}

/** What the person typed as a subject, on one line. "New" is the page's own word for having none. */
export function cleanSubject(input: string): string {
  const subject = input.replace(/\s+/g, ' ').trim().slice(0, MAX_SUBJECT).trim()
  return subject.toLowerCase() === 'new' ? '' : subject
}

/** Words too common to say what a subject is about. */
const PLAIN = new Set([
  'and',
  'for',
  'from',
  'the',
  'with',
  'our',
  'my',
  'your',
  'new',
  'other',
  'on',
  'of',
  'in',
  'to',
])

const wordsOf = (text: string): string[] =>
  (text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [])
    .filter((word) => word.length > 1 && !PLAIN.has(word))
    // "Boards" and "board" are one word here.
    .map((word) => (word.length > 3 ? word.replace(/s$/, '') : word))

/**
 * The subject a new thing goes under: the one its title shares the most words with. When none does,
 * or two do equally, it has no subject yet and the person gives it one.
 */
export function subjectFor(title: string, subjects: Iterable<string>): string {
  const said = new Set(wordsOf(title))
  const scored = [...new Set(subjects)]
    .filter(Boolean)
    .map((subject) => ({ subject, shared: new Set(wordsOf(subject).filter((word) => said.has(word))).size }))
    .sort((a, b) => b.shared - a.shared)
  const [first, second] = scored
  return first && first.shared > 0 && first.shared !== second?.shared ? first.subject : ''
}
