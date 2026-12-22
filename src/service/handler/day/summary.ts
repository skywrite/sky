import * as path from 'node:path'
import { Marked } from 'marked'
import { slackEmojiExtension } from '#lib/emoji/mod.ts'
import splitYamlMarkdown from '#shared/models/Markdown/util/splitYamlMarkdown.ts'
import { readMarkdownContent } from '../markdown-preview/content.ts'
import { passage, section, takeLabel, textOf, type SummaryPassage } from '../summaryMarkdown.ts'

export { daySourceHref, type SummaryPassage, type SummarySource } from '../summaryMarkdown.ts'

const lexer = new Marked().use(slackEmojiExtension())

export interface SummaryMoment extends SummaryPassage {
  title: string
  when: string | null
}

export interface DaySummary {
  /** Notebook-relative path to the saved summary, which remains the complete record. */
  path: string
  version: number
  headline: string | null
  location: string | null
  opening: SummaryPassage
  moments: SummaryMoment[]
  /** Summaries without the recognized opening are still readable as documents. */
  documentHtml: string | null
  /** True when Refreshable closed days is enabled and the day's files changed after summary.md was written. */
  stale?: boolean
}

/** Read the saved opening structurally; no new prose, inferred moments, or AI call. */
export function parseDaySummary(content: string, summaryPath: string, version = 0): DaySummary {
  const { markdown } = splitYamlMarkdown(content.replaceAll('\r\n', '\n'))
  const tokens = lexer.lexer(markdown.replace(/<!--[\s\S]*?-->/g, '').trim())
  const glance = section(tokens, 'day at a glance')
  const momentTokens = section(tokens, 'meaningful moments') ?? []
  const moments: SummaryMoment[] = []
  for (let i = 0; i < momentTokens.length; i++) {
    const heading = momentTokens[i]
    if (heading.type !== 'heading' || heading.depth !== 3) continue
    let end = i + 1
    while (end < momentTokens.length) {
      const next = momentTokens[end]
      if (next.type === 'heading' && next.depth === 3) break
      end++
    }
    const body = momentTokens.slice(i + 1, end)
    const when = takeLabel(body, 'When', tokens.links)
    moments.push({ title: textOf(heading.text), when, ...passage(body, summaryPath) })
    i = end - 1
  }
  let headline: string | null = null
  if (glance) {
    const at = glance.findIndex((token) => token.type === 'heading' && token.depth === 3)
    const heading = glance[at]
    if (heading?.type === 'heading') {
      headline = textOf(heading.text)
      glance.splice(at, 1)
    }
  }
  const location = glance ? takeLabel(glance, 'Location', tokens.links) : null
  return {
    path: summaryPath,
    version,
    headline,
    location,
    opening: passage(glance ?? [], summaryPath),
    moments,
    documentHtml: glance === null && moments.length === 0 ? passage(tokens, summaryPath, false).html : null,
  }
}

export async function readDaySummary(dayDir: string, notebookRoot: string): Promise<DaySummary | null> {
  const file = path.join(dayDir, 'summary.md')
  try {
    const { content, version } = await readMarkdownContent(file)
    return parseDaySummary(content, path.relative(notebookRoot, file).split(path.sep).join('/'), version)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw error
  }
}
