import type { VoiceCompaction, VoiceLesson, VoiceOrganizePlan, VoiceRulesSaveMeta, VoiceRulesVersion } from './types.ts'

export interface ChangeDescription {
  title: string
  summary: string
  highlights: string[]
}

interface ParsedRule {
  heading: string
  scope: string
  body: string
  raw: string
}

const stripMarkdown = (text: string) =>
  text
    .replace(/\*\*(.+?)\*\*/g, '$1')
    .replace(/\*(.+?)\*/g, '$1')
    .trim()

const clip = (text: string, max: number) => (text.length <= max ? text : `${text.slice(0, max - 1).trimEnd()}…`)

const countWords = (text: string) => {
  const matches = text.match(/[A-Za-z0-9'’]+/g)
  return matches ? matches.length : 0
}

function listTopics(items: readonly string[], limit = 3): string {
  const unique = [...new Set(items.map((item) => item.trim()).filter(Boolean))]
  if (!unique.length) return ''
  if (unique.length <= limit) {
    if (unique.length === 1) return unique[0]!
    if (unique.length === 2) return `${unique[0]} and ${unique[1]}`
    return `${unique.slice(0, -1).join(', ')}, and ${unique.at(-1)}`
  }
  return `${unique.slice(0, limit).join(', ')}, and ${unique.length - limit} more`
}

/** Extract `## Heading` sections and bullet rules (`- **Scope:** text` or `- text`). */
function parseGuideStructure(markdown: string): { headings: string[]; rules: ParsedRule[]; paragraphs: string[] } {
  const headings: string[] = []
  const rules: ParsedRule[] = []
  const paragraphs: string[] = []
  let currentHeading = ''

  for (const rawLine of markdown.replaceAll('\r\n', '\n').split('\n')) {
    const line = rawLine.trim()
    if (!line || line.startsWith('# ')) continue
    if (line.startsWith('## ')) {
      currentHeading = stripMarkdown(line.slice(3))
      if (currentHeading) headings.push(currentHeading)
      continue
    }
    if (/^[-*]\s+/.test(line)) {
      const content = line.replace(/^[-*]\s+/, '').trim()
      const boldScope = content.match(/^\*\*([^*:]+):?\*\*:?\s*(.*)$/)
      if (boldScope) {
        rules.push({
          heading: currentHeading,
          scope: boldScope[1]!.replace(/:$/, '').trim(),
          body: boldScope[2]!.trim(),
          raw: content,
        })
      } else {
        const plainScope = content.match(/^([^:]{2,40}):\s+(.*)$/)
        rules.push({
          heading: currentHeading,
          scope: plainScope ? stripMarkdown(plainScope[1]!) : currentHeading || 'Rule',
          body: plainScope ? plainScope[2]!.trim() : content,
          raw: content,
        })
      }
      continue
    }
    paragraphs.push(line)
  }

  return { headings, rules, paragraphs }
}

/** Assemble clean `# Writing rules` Markdown deterministically from an Organize plan + any kept dropped items. */
export function assembleOrganizedRules(plan: VoiceOrganizePlan, keptDropped: readonly string[] = []): string {
  const parts = ['# Writing rules']
  for (const section of plan.sections) {
    const heading = section.heading.replace(/^#+\s*/, '').trim()
    const bullets = section.rules.map((rule) => `- ${rule.text.replace(/^[-*]\s+/, '').trim()}`).join('\n')
    if (heading && bullets) parts.push(`## ${heading}\n\n${bullets}`)
  }
  const kept = keptDropped.map((item) => item.replace(/^[-*]\s+/, '').trim()).filter(Boolean)
  if (kept.length) {
    parts.push(`## General\n\n${kept.map((item) => `- ${item}`).join('\n')}`)
  }
  return `${parts.join('\n\n')}\n`
}

/**
 * Insert newly folded lessons into an existing Style Guide without rewriting other text.
 * When the guide already uses `##` headings and a lesson's scope clearly matches one,
 * place the bullet neatly at the end of that section; otherwise append at the bottom.
 */
export function insertLessonsIntoRules(rulesText: string, lessons: readonly VoiceLesson[]): string {
  if (!lessons.length) return rulesText
  const normalized = rulesText.replaceAll('\r\n', '\n')
  const headingMatches = [...normalized.matchAll(/^##\s+(.+)$/gm)]
  if (!headingMatches.length) {
    const additions = lessons.map((lesson) => `- **${lesson.scope}:** ${lesson.text}`).join('\n\n')
    return `${normalized.trimEnd()}\n\n${additions}\n`
  }

  // Split into preamble + { heading, body } sections while preserving exact existing prose.
  const sections: Array<{ header: string; title: string; body: string }> = []
  const preamble = normalized.slice(0, headingMatches[0]!.index!)
  for (let i = 0; i < headingMatches.length; i++) {
    const match = headingMatches[i]!
    const start = match.index!
    const lineEnd = normalized.indexOf('\n', start)
    const bodyStart = lineEnd === -1 ? normalized.length : lineEnd + 1
    const nextStart = i + 1 < headingMatches.length ? headingMatches[i + 1]!.index! : normalized.length
    sections.push({
      header: normalized.slice(start, bodyStart).trimEnd(),
      title: stripMarkdown(match[1]!).toLowerCase(),
      body: normalized.slice(bodyStart, nextStart),
    })
  }

  const tokensOf = (text: string) =>
    new Set(
      text
        .toLowerCase()
        .replace(/[^a-z0-9\s]/g, ' ')
        .split(/\s+/)
        .filter((word) => word.length >= 3 && !['and', 'the', 'for', 'with', 'messages', 'rules'].includes(word)),
    )

  const unmatched: VoiceLesson[] = []
  for (const lesson of lessons) {
    const scopeTokens = tokensOf(lesson.scope)
    let bestIndex = -1
    let bestScore = 0
    for (let i = 0; i < sections.length; i++) {
      const headingTokens = tokensOf(sections[i]!.title)
      let overlap = 0
      for (const token of scopeTokens) {
        if (headingTokens.has(token)) overlap += 2
        else if (
          sections[i]!.title.includes(token) ||
          [...headingTokens].some(
            (headingToken) =>
              headingToken.length >= 4 &&
              token.length >= 4 &&
              (token.startsWith(headingToken) || headingToken.startsWith(token)),
          )
        )
          overlap += 1
      }
      if (overlap > bestScore) {
        bestScore = overlap
        bestIndex = i
      }
    }
    if (bestIndex >= 0 && bestScore > 0) {
      const target = sections[bestIndex]!
      const bullet = `- **${lesson.scope}:** ${lesson.text}`
      const trimmedBody = target.body.trimEnd()
      target.body = trimmedBody ? `${trimmedBody}\n${bullet}\n\n` : `\n${bullet}\n\n`
    } else {
      unmatched.push(lesson)
    }
  }

  let rebuilt = preamble
  for (const section of sections) {
    rebuilt += `${section.header}\n${section.body}`
  }
  rebuilt = rebuilt.trimEnd()
  if (unmatched.length) {
    const tail = unmatched.map((lesson) => `- **${lesson.scope}:** ${lesson.text}`).join('\n')
    rebuilt = `${rebuilt}\n\n${tail}`
  }
  return `${rebuilt}\n`
}

/**
 * Produce a concrete, human-readable description of what actually changed between two versions of `rules.md`
 * (identifying edited/added/removed scopes, headings, and word deltas instead of generic "Edited Style Guide").
 */
export function describeRulesDiff(beforeText: string, afterText: string, prefix?: string): ChangeDescription {
  const before = parseGuideStructure(beforeText)
  const after = parseGuideStructure(afterText)

  const addedHeadings = after.headings.filter((h) => !before.headings.includes(h))
  const removedHeadings = before.headings.filter((h) => !after.headings.includes(h))

  // Match bullets by exact raw first, then by scope+heading so reworded rules register as updated rather than add+del.
  const beforeRemaining = [...before.rules]
  const afterRemaining = [...after.rules]
  for (let i = afterRemaining.length - 1; i >= 0; i--) {
    const matchIdx = beforeRemaining.findIndex((rule) => rule.raw === afterRemaining[i]!.raw)
    if (matchIdx >= 0) {
      beforeRemaining.splice(matchIdx, 1)
      afterRemaining.splice(i, 1)
    }
  }

  const updated: Array<{ scope: string; before: ParsedRule; after: ParsedRule }> = []
  for (let i = afterRemaining.length - 1; i >= 0; i--) {
    const candidate = afterRemaining[i]!
    const matchIdx = beforeRemaining.findIndex(
      (rule) => rule.scope.toLowerCase() === candidate.scope.toLowerCase() && rule.scope !== 'Rule',
    )
    if (matchIdx >= 0) {
      updated.push({ scope: candidate.scope, before: beforeRemaining[matchIdx]!, after: candidate })
      beforeRemaining.splice(matchIdx, 1)
      afterRemaining.splice(i, 1)
    }
  }

  const added = afterRemaining
  const removed = beforeRemaining
  const highlights: string[] = []

  if (addedHeadings.length)
    highlights.push(`Added ${addedHeadings.length === 1 ? 'section' : 'sections'}: ${listTopics(addedHeadings, 4)}`)
  if (removedHeadings.length)
    highlights.push(
      `Removed ${removedHeadings.length === 1 ? 'section' : 'sections'}: ${listTopics(removedHeadings, 4)}`,
    )

  for (const item of updated.slice(0, 4)) {
    highlights.push(`Updated ${item.scope}: ${clip(stripMarkdown(item.after.body || item.after.raw), 110)}`)
  }
  for (const item of added.slice(0, 4)) {
    highlights.push(`Added ${item.scope}: ${clip(stripMarkdown(item.body || item.raw), 110)}`)
  }
  for (const item of removed.slice(0, 3)) {
    highlights.push(`Removed ${item.scope}: ${clip(stripMarkdown(item.body || item.raw), 110)}`)
  }

  const clauses: string[] = []
  if (updated.length)
    clauses.push(
      `Updated ${listTopics(
        updated.map((u) => u.scope),
        2,
      )}`,
    )
  if (added.length) {
    const named = added.map((a) => a.scope).filter((s) => s !== 'Rule')
    clauses.push(
      named.length ? `added ${listTopics(named, 2)}` : `added ${added.length} ${added.length === 1 ? 'rule' : 'rules'}`,
    )
  }
  if (removed.length) {
    const named = removed.map((r) => r.scope).filter((s) => s !== 'Rule')
    clauses.push(
      named.length
        ? `removed ${listTopics(named, 2)}`
        : `removed ${removed.length} ${removed.length === 1 ? 'rule' : 'rules'}`,
    )
  }
  if (!clauses.length && addedHeadings.length) {
    clauses.push(`Organized under ${listTopics(addedHeadings, 3)}`)
  }

  const wordDiff = countWords(afterText) - countWords(beforeText)
  if (!clauses.length) {
    if (after.paragraphs.join('\n') !== before.paragraphs.join('\n')) {
      clauses.push(wordDiff < -5 ? 'Shortened Style Guide guidance' : 'Refined Style Guide phrasing')
    } else {
      clauses.push('Updated Style Guide formatting')
    }
  }

  const rawTitle = clauses.join('; ')
  const titled = rawTitle.charAt(0).toUpperCase() + rawTitle.slice(1)
  const title = clip(prefix ? `${prefix}: ${titled}` : titled, 140)

  const statParts: string[] = []
  if (added.length) statParts.push(`${added.length} added`)
  if (updated.length) statParts.push(`${updated.length} refined`)
  if (removed.length) statParts.push(`${removed.length} removed`)
  if (addedHeadings.length)
    statParts.push(`${addedHeadings.length} new ${addedHeadings.length === 1 ? 'heading' : 'headings'}`)
  const deltaText =
    wordDiff > 0 ? `+${wordDiff} words` : wordDiff < 0 ? `${Math.abs(wordDiff)} fewer words` : 'same word count'
  const summary = statParts.length ? `${statParts.join(', ')} (${deltaText}).` : `Style Guide edited (${deltaText}).`

  return { title, summary, highlights: highlights.slice(0, 6) }
}

/** Build a concrete history description for a folded batch of learned lessons. */
export function describeFoldChange(plan: VoiceCompaction, batchCount: number): ChangeDescription {
  const scopes = plan.lessons.map((lesson) => lesson.scope)
  const highlights = plan.lessons.slice(0, 6).map((lesson) => `Added ${lesson.scope}: ${clip(lesson.text, 120)}`)
  if (plan.covered.length) {
    highlights.push(
      `${plan.covered.length} ${plan.covered.length === 1 ? 'edit was' : 'edits were'} already covered by existing rules`,
    )
  }

  if (plan.lessons.length === 0) {
    return {
      title: `Confirmed ${batchCount} ${batchCount === 1 ? 'learning' : 'learnings'} already covered`,
      summary: 'Existing Style Guide rules already preserved these preferences.',
      highlights,
    }
  }

  if (plan.lessons.length === 1) {
    const only = plan.lessons[0]!
    return {
      title: clip(`Learned rule for ${only.scope}`, 140),
      summary: clip(only.text, 240),
      highlights,
    }
  }

  return {
    title: clip(`Added ${plan.lessons.length} rules for ${listTopics(scopes, 3)}`, 140),
    summary: `Merged ${batchCount} confirmed ${batchCount === 1 ? 'edit' : 'edits'} into your Style Guide (${plan.lessons.length} new rules${plan.covered.length ? `, ${plan.covered.length} already covered` : ''}).`,
    highlights,
  }
}

export function describeRestoreChange(target: VoiceRulesVersion): ChangeDescription {
  return {
    title: clip(`Restored v${target.version} (${target.title})`, 140),
    summary: `Reverted Style Guide to snapshot v${target.version} without removing newer history.`,
    highlights: [`Restored content from v${target.version}`],
  }
}

/** Fill in any missing title/summary on a manual/seeded/organized save from the actual before→after diff. */
export function resolveSaveDescription(
  beforeText: string,
  afterText: string,
  meta?: VoiceRulesSaveMeta,
): { source: VoiceRulesVersion['source']; title: string; summary: string; highlights: string[] } {
  const computed = describeRulesDiff(beforeText, afterText)
  return {
    source: meta?.source ?? 'manual',
    title: meta?.title?.trim() || computed.title,
    summary: meta?.summary?.trim() || computed.summary,
    highlights: meta?.highlights?.length ? meta.highlights.slice(0, 8) : computed.highlights,
  }
}
