import { readdir, readFile, stat } from 'node:fs/promises'
import * as path from 'node:path'
import { notebookFile } from '#lib/outbox/files.ts'
import ChatDocument from '#shared/models/Chat/document/mod.ts'
import stripHtmlComments from '#shared/models/Markdown/Document/_stripHtmlComments.ts'
import splitYamlMarkdown from '#shared/models/Markdown/util/splitYamlMarkdown.ts'
import type ProjectStore from '#shared/models/Store/ProjectStore/mod.ts'
import { dayActionDir, dayDir } from '#shared/nbfs/mod.ts'
import type { PlainDate } from '#universal/dates/nbdt/mod.ts'

export interface OpenQuestion {
  name: string
  title: string
  since: string | null
  context: string
  revision: string
  checks?: { at: number; belief: string; task: string; since: string }[]
}

export interface Evidence {
  file: string
  kind: 'Journal' | 'Meeting' | 'Message' | 'Chat'
  day: string
  text: string
}

/** Project documents have no authoritative day. Only investigation uses them, never the daily review. */
export type Passage = Evidence | { file: string; kind: 'Document'; day: null; text: string }

export const normalizeQuote = (s: string) => s.replace(/\s+/g, ' ').trim()

/** Only the person's words from chats. A suggestion from the assistant cannot confirm its own advice. */
export async function evidenceText(root: string, source: Pick<Passage, 'file' | 'kind'>): Promise<string> {
  const file = await notebookFile(root, source.file)
  if ((await stat(file)).size > 2_000_000) return ''
  const raw = stripHtmlComments(await readFile(file, 'utf8'))
  if (source.kind === 'Chat')
    return ChatDocument.fromMarkdown(raw)
      .conversation.filter((turn) => turn.role === 'user')
      .map((turn) => turn.content)
      .join('\n\n')
  const { yaml, markdown } = splitYamlMarkdown(raw)
  const author = source.kind === 'Message' ? yaml.match(/^from: .+$/m)?.[0] : undefined
  return author ? `${author}\n${markdown}` : markdown
}

const words = (s: string) => s.toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) ?? []
const common = new Set(
  'the and with for that this when what why which should before after until from your how will have about does would could there are make'.split(
    ' ',
  ),
)

function searchTerms(title: string, context: string) {
  const terms = new Map<string, number>()
  for (const word of words(context)) if (!common.has(word)) terms.set(word, 1)
  for (const word of words(title)) if (!common.has(word)) terms.set(word, 5)
  return terms
}

const scoreText = (text: string, terms: Map<string, number>) =>
  [...new Set(words(text))].reduce((sum, word) => sum + (terms.get(word) ?? 0), 0)

function bestPassage(body: string, terms: Map<string, number>) {
  let score = 0
  let text = ''
  for (let start = 0; start < body.length; start += 1200) {
    const passage = body.slice(start, start + 1700)
    const value = scoreText(passage, terms)
    if (value > score) {
      score = value
      text = passage
    }
  }
  return { score, text }
}

/** Use the project index for discovery only. A stale entry must never be quoted as current evidence. */
export async function projectEvidence(
  root: string,
  projects: ProjectStore | undefined,
  title: string,
  context: string,
): Promise<Passage[]> {
  if (!projects) return []
  const terms = searchTerms(title, context)
  const candidates: Array<{ file: string; score: number }> = []
  for (const collection of [projects.getAll(), projects.getDocuments()]) {
    for (const item of collection) {
      const file = path.relative(root, item.path)
      const score = scoreText(file, terms) + scoreText(item.doc.markdown.slice(0, 8000), terms)
      if (score > 5) candidates.push({ file, score })
    }
  }
  const top = candidates.sort((a, b) => b.score - a.score).slice(0, 8)
  const passages = await Promise.all(
    top.map(async ({ file }): Promise<Passage | null> => {
      const body = await evidenceText(root, { file, kind: 'Document' }).catch(() => '')
      const { text, score } = bestPassage(body, terms)
      if (!text || score + scoreText(file, terms) <= 5) return null
      return { file, kind: 'Document', day: null, text }
    }),
  )
  return passages.filter((p) => p !== null)
}

/** Rank short passages per question so a busy inbox cannot fill the entire model request. */
export async function recentEvidence(
  root: string,
  timeDir: string,
  today: PlainDate,
  questions: OpenQuestion[],
): Promise<Evidence[]> {
  const topics = questions.map((q) => {
    const terms = searchTerms([q.title, ...(q.checks ?? []).map((c) => c.belief + ' ' + c.task)].join(' '), q.context)
    return { terms, since: q.since, best: [] as Array<{ score: number; source: Evidence }> }
  })
  for (let back = 0; back < 14; back++) {
    const day = today.addDays(-back)
    if (topics.every(({ since }) => since && since > day.ymd)) break
    const dirs = [
      ['Journal', path.join(dayDir(day), 'journal')],
      ['Meeting', dayActionDir('meeting', day)],
      ['Chat', dayActionDir('chat', day)],
      ['Message', dayActionDir('message', day)],
    ] as const
    for (const [kind, folder] of dirs) {
      const dir = path.join(timeDir, folder)
      const names = (await readdir(dir, { withFileTypes: true }).catch(() => []))
        .filter((item) => item.isFile() && !item.name.startsWith('.') && item.name.endsWith('.md'))
        .map((item) => item.name)
        .sort()
        .reverse()
      for (let at = 0; at < names.length; at += 12) {
        const sources = await Promise.all(
          names.slice(at, at + 12).map(async (name) => {
            const file = path.relative(root, path.join(dir, name))
            return { file, day: day.ymd, kind, text: await evidenceText(root, { file, kind }).catch(() => '') }
          }),
        )
        for (const source of sources) {
          for (const topic of topics) {
            if (!source.text || (topic.since && topic.since > source.day)) continue
            const { score, text } = bestPassage(source.text, topic.terms)
            if (score < 3) continue
            topic.best.push({ score, source: { ...source, text } })
            topic.best.sort((a, b) => b.score - a.score)
            topic.best.length = Math.min(24, topic.best.length)
          }
        }
      }
    }
  }
  const chosen = new Map<string, Evidence>()
  for (let rank = 0; rank < 24; rank++) {
    for (const topic of topics) {
      const hit = topic.best[rank]?.source
      if (hit && !chosen.has(hit.file)) chosen.set(hit.file, hit)
      if (chosen.size >= 60) return [...chosen.values()]
    }
  }
  return [...chosen.values()]
}
