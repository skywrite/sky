import type { Scores } from '../vocabulary/mod.ts'
import type { Source } from './catalog.ts'

type Kind = 'person' | 'organization' | 'tag' | 'series' | 'project' | 'channel'
type Candidate = { kind: Kind; label: string; aliases: string[]; count: number; score: number }
const terms = (raw: string) => [
  ...new Set(
    (raw.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [])
      .filter(
        (t) =>
          t.length > 1 &&
          !/^(?:all|the|in|and|from|to|our|about|for|with|my|show|me|every|where|on|of|slack|posts?|messages?|channel)$/.test(
            t,
          ),
      )
      .map((t) =>
        t.replace(/ies$/, 'y').replace(/(call|meeting|sync|note|report|document|contract|schedule|project)s$/, '$1'),
      ),
  ),
]
const family = (word: string) => (/^(?:call|meeting|sync)$/.test(word) ? 'meeting' : word)
function rank(wanted: string[], actual: string[]) {
  const common = actual.filter((t) => wanted.includes(t))
  const alike = actual.filter((t) => wanted.some((w) => family(w) === family(t)))
  if (!alike.length || (!alike.some((t) => family(t) !== 'meeting') && wanted.some((t) => family(t) !== 'meeting')))
    return 0
  return (common.length + alike.length) / (1 + actual.length + wanted.length)
}
const tokens = new WeakMap<Source, string[][]>()
export function relatedRank(query: string) {
  const wanted = terms(query)
  return (source: Source, labels: string[]) => {
    let words = tokens.get(source)
    if (!words) {
      words = labels.map(terms)
      tokens.set(source, words)
    }
    let label = '',
      score = 0
    for (const [i, t] of words.entries()) {
      const n = rank(wanted, t)
      if (n > score) {
        label = labels[i]
        score = n
      }
    }
    return { label, score }
  }
}
const indexes = new WeakMap<Source[], Candidate[]>()
function index(rows: Source[], scores?: Scores) {
  const seen = new Map<string, Candidate>()
  function add(kind: Kind, label: string, aliases: string[] = [], score = 0) {
    if (!label || label.length > 100 || /[\r\n]/.test(label)) return
    const key = kind + ' ' + label.toLowerCase()
    const prior = seen.get(key)
    if (prior) prior.count++
    else seen.set(key, { kind, label, aliases, count: 1, score })
  }
  for (const { item, entry, values } of rows) {
    if (item.kind === 'person' || item.kind === 'org') {
      const people = item.kind === 'person' ? scores?.people : scores?.orgs
      add(
        item.kind === 'person' ? 'person' : 'organization',
        item.title,
        entry.names,
        people?.get(item.title.toLowerCase())?.score,
      )
    }
    for (const t of values.tag) add('tag', t, [], scores?.tags.get(t.toLowerCase())?.score)
    for (const s of values.series) add('series', s)
    for (const p of values.project) add('project', p)
    if (item.kind === 'message' && entry.doc.yaml['medium'] === 'Slack') {
      for (const channel of String(entry.doc.yaml['to'] ?? '').match(/#[\w.-]+/g) ?? []) add('channel', channel)
    }
  }
  return [...seen.values()]
}
export type Hint = { kind: Kind; key: string; matches: string[]; count: number }
export function candidates(rows: Source[], query: string, scores?: () => Scores) {
  let options = indexes.get(rows)
  if (!options) {
    options = index(rows, scores?.())
    indexes.set(rows, options)
  }
  const words = terms(query)
  const ranked = options
    .flatMap((c) => {
      const labels = [c.label, ...c.aliases]
      const match = Math.max(...labels.map((s) => rank(words, terms(s))))
      if (!match) return []
      const matches = words.filter((t) => labels.some((s) => terms(s).includes(t)))
      const weight = match + Math.min(0.08, Math.log1p(Math.max(0, c.score)) * 0.01) + Math.min(0.03, c.count / 1000)
      return [{ c, matches, rank: weight }]
    })
    .sort((a, b) => b.rank - a.rank || b.c.score - a.c.score || b.c.count - a.c.count)
  const hints: Hint[] = []
  const keys = new Map<string, string>()
  for (const { c, matches } of ranked) {
    if (hints.length === 12) break
    if (hints.filter((h) => h.kind === c.kind).length >= 3) continue
    const key = '@ref' + (hints.length + 1)
    keys.set(key, c.label)
    hints.push({ key, kind: c.kind, matches, count: c.count })
  }
  return { hints, keys }
}
