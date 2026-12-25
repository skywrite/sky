import { autoTagFromScores } from '#lib/notebook/enrich/autoTag.ts'
import type { TagCount } from '#lib/notebook/enrich/corpus.ts'
import { formatMomentDateContext } from '#lib/photos/describe.ts'
import type { PlainDateTime } from '#universal/dates/nbdt/mod.ts'

export interface MomentTagMediaItem {
  sceneSummary?: string
  caption?: string
  rel?: readonly string[]
}

export interface MomentTagEnrichInput {
  summary: string
  when?: PlainDateTime
  endWhen?: PlainDateTime
  where?: string
  who?: string | readonly string[]
  body?: string
  items?: readonly MomentTagMediaItem[]
}

export type MomentTagEnricher = (input: MomentTagEnrichInput) => Promise<string | undefined>

const MOMENT_TAG_MODEL = { task: 'moment-tags' as const }
const MOMENT_MAX_TAGS = 4

function normalizeWho(who: string | readonly string[] | undefined): string | undefined {
  if (!who) return undefined
  const text =
    typeof who === 'string'
      ? who.trim()
      : who
          .map((v) => v.trim())
          .filter(Boolean)
          .join(', ')
  return text || undefined
}

/** Build the plain-text summary fed to the closed-menu tag classifier for a personal Moment. */
export function buildMomentTagBody(input: MomentTagEnrichInput): string {
  const sections: string[] = []
  const meta: string[] = []
  if (input.when) meta.push(`Date: ${formatMomentDateContext(input.when, input.endWhen)}`)
  const whoText = normalizeWho(input.who)
  if (whoText) meta.push(`Who: ${whoText}`)
  if (input.where?.trim()) meta.push(`Where: ${input.where.trim()}`)
  if (meta.length > 0) sections.push(meta.join('\n'))

  const body = input.body?.trim()
  if (body) sections.push(body)

  const mediaLines = (input.items ?? [])
    .map((item) => {
      const text = [item.sceneSummary?.trim(), item.caption?.trim()].filter(Boolean).join(' — ')
      const people = (item.rel ?? []).filter((r) => r.trim() && !r.includes('/'))
      const suffix = people.length > 0 ? ` (${people.join(', ')})` : ''
      return text ? `- ${text}${suffix}` : ''
    })
    .filter(Boolean)
  if (mediaLines.length > 0) {
    sections.push(`Photos & clips:\n${mediaLines.join('\n')}`)
  }

  return sections.join('\n\n')
}

/**
 * Pick notebook tags for a personal Moment from the scored notebook tag vocabulary
 * using the configurable `moment-tags` task (`Settings → AI → Models → By Task`).
 * Closed-menu by construction and never throws; returns `undefined` when abstaining.
 */
export async function enrichMomentTags(
  input: MomentTagEnrichInput,
  options: { tagMenu?: () => TagCount[] } = {},
): Promise<string | undefined> {
  const body = buildMomentTagBody(input)
  const summary = input.summary.trim()
  if (!summary && !body) return undefined

  const menu = options.tagMenu ? options.tagMenu() : undefined
  return await autoTagFromScores(
    {
      summary,
      to: normalizeWho(input.who),
      body: body || summary,
    },
    {
      kind: 'personal moment',
      maxTags: MOMENT_MAX_TAGS,
      role: MOMENT_TAG_MODEL,
      ...(menu ? { menu } : {}),
    },
  )
}
