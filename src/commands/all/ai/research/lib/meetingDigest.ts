/**
 * Meeting digests for crowded research results.
 *
 * Sky writes every meeting to one template (`audio/transcript/prompts/transcript-summary.prompt.md`): a head of
 * Time/Date, Attendees, Meeting Summary, Purpose and Context, then discussion sections, then closing sections for
 * what was decided and what is still open. A long write-up runs to about 30,000 characters, and one query result
 * holds at most 120,000. So a query for a week of meetings returned the opening pages of a few of them, and the
 * meetings agent walked the rest a day at a time until its steps ran out and its report was cut short. When a
 * result's meetings do not all fit, each now comes back as a digest: its head and closing sections, naming the
 * discussion it leaves out. One query covers the period, and the agent reads only the discussion it needs.
 */

import type { DocumentPageFetcher } from '#shared/models/AI/DocumentPages/client.ts'
import { type DocumentPage, isDocumentPage } from '#shared/models/AI/DocumentPages/mod.ts'
import { isActionPath } from '#shared/nbfs/actionKinds.ts'

/** The sections a meeting write-up opens with, kept whole in a digest. */
const HEAD_SECTIONS = new Set(['Time/Date', 'Attendees', 'Meeting Summary', 'Purpose', 'Context'])
/** The template's closing sections: a digest keeps everything from the first of them to the end. */
const CLOSING_SECTION = /^(?:Decisions|Action Items(?: \(.+\))?|Important Questions|Loose Ends)$/
/** Pages read past a meeting's first to reach its closing sections: write-ups run to about 30,000 characters. */
const MAX_EXTRA_PAGES = 2

/** A meeting's digest in place of its page. It is not a run of the document's text, so no offset in it continues the document. */
export interface MeetingDigestPage extends DocumentPage {
  digest: true
}

/**
 * A meeting write-up cut to its head and closing sections, with a line naming the discussion left out.
 * Undefined when the text does not follow the meeting template or has no discussion to leave out. Pure.
 */
export function meetingDigest(text: string): string | undefined {
  const sections = [...text.matchAll(/^## (.+?)[ \t]*$/gm)].map((match) => ({ title: match[1]!, at: match.index }))
  if (!sections.some((section) => section.title === 'Meeting Summary')) return undefined
  const body = sections.findIndex((section) => !HEAD_SECTIONS.has(section.title))
  if (body === -1) return undefined
  const closing = sections.findIndex((section, i) => i >= body && CLOSING_SECTION.test(section.title))
  const discussion = sections.slice(body, closing === -1 ? undefined : closing)
  if (discussion.length === 0) return undefined
  const leftOut = discussion.map((section) => section.title).join('; ')
  return [
    text.slice(0, sections[body]!.at).trimEnd(),
    `[Digest: the discussion is left out (${leftOut}). Read a section with notebook_read, setting find to its heading.]`,
    ...(closing === -1 ? [] : [text.slice(sections[closing]!.at).trim()]),
  ].join('\n\n')
}

/**
 * A query result's pages, with every meeting a digest when the meetings' pages would not all fit in `maxChars`.
 * A long meeting's closing sections lie past its first page, so the rest of it is read first, a page at a time.
 * A meeting that cannot be read whole, or does not follow the template, keeps its page, as does every other
 * document.
 */
export async function digestCrowdedMeetings(
  pages: DocumentPage[],
  maxChars: number,
  fetchPages: DocumentPageFetcher,
): Promise<DocumentPage[]> {
  const meetings = pages.filter((page) => page.offset === 0 && isActionPath('meeting', page.path))
  const chars = meetings.reduce((sum, page) => sum + page.markdown.length, 0)
  if (meetings.length < 2 || chars <= maxChars) return pages

  const whole = new Map<string, { text: string; next?: number }>(
    meetings.map((page) => [page.path, { text: page.markdown, next: page.nextOffset }]),
  )
  for (let round = 0; round < MAX_EXTRA_PAGES; round++) {
    const open = [...whole].filter(([, read]) => read.next !== undefined)
    if (open.length === 0) break
    const more = await fetchPages(open.map(([path, read]) => ({ path, offset: read.next })))
    open.forEach(([path, read], i) => {
      const page = more[i]
      const next = read.next!
      if (!page || !isDocumentPage(page) || page.offset > next) {
        whole.delete(path)
        return
      }
      read.text += page.markdown.slice(next - page.offset)
      read.next = page.nextOffset
    })
  }

  return pages.map((page) => {
    const read = whole.get(page.path)
    const markdown = read && read.next === undefined ? meetingDigest(read.text) : undefined
    if (!markdown) return page
    const digest: MeetingDigestPage = {
      path: page.path,
      markdown,
      offset: 0,
      totalChars: page.totalChars,
      truncated: true,
      digest: true,
    }
    return digest
  })
}
