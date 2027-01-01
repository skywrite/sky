import { Button, SegmentedControl } from '@mantine/core'
import { useMemo, useState } from 'react'
import type { VoiceOrganizePreview, VoiceRulesSaveMeta } from '#lib/writingVoice/types.ts'
import { renderStatic } from '../editor/wysiwyg/render.ts'
import { RenderedHtml } from '../lib/renderedHtml.tsx'
import { MarkdownDiffView } from './MarkdownDiffView.tsx'
import { countGuideStructure, inlineMarkdownHtml, wordCharDiffHtml } from './rulesDiff.ts'

function SparkIcon() {
  return (
    <svg
      width="15"
      height="15"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M12 3c.4 4.5 2.5 6.6 7 7-4.5.4-6.6 2.5-7 7-.4-4.5-2.5-6.6-7-7 4.5-.4 6.6-2.5 7-7Z" />
    </svg>
  )
}

function assembleProposal(preview: VoiceOrganizePreview, keptDropped: ReadonlySet<number>): string {
  const parts = ['# Writing rules']
  for (const section of preview.sections) {
    const heading = section.heading.replace(/^#+\s*/, '').trim()
    const bullets = section.rules.map((rule) => `- ${rule.text.replace(/^[-*]\s+/, '').trim()}`).join('\n')
    if (heading && bullets) parts.push(`## ${heading}\n\n${bullets}`)
  }
  const kept = preview.dropped
    .filter((_, index) => keptDropped.has(index))
    .map((item) => item.original.replace(/^[-*]\s+/, '').trim())
    .filter(Boolean)
  if (kept.length) {
    parts.push(`## General\n\n${kept.map((item) => `- ${item}`).join('\n')}`)
  }
  return `${parts.join('\n\n')}\n`
}

function existingHeadings(markdown: string): Set<string> {
  const headings = new Set<string>()
  for (const line of markdown.split('\n')) {
    const trimmed = line.trim()
    if (trimmed.startsWith('## ')) headings.add(trimmed.slice(3).trim().toLowerCase())
  }
  return headings
}

function ruleTagLabel(kind: 'kept' | 'moved' | 'tightened' | 'merged', sourceCount: number): string {
  if (kind === 'merged') return sourceCount > 1 ? `Merged from ${sourceCount}` : 'Merged'
  if (kind === 'tightened') return 'Tightened'
  if (kind === 'moved') return 'Moved'
  return 'Kept'
}

export function OrganizeReviewCard({
  currentText,
  preview,
  busy,
  onApply,
  onCancel,
}: {
  currentText: string
  preview: VoiceOrganizePreview
  busy: boolean
  onApply: (text: string, meta: VoiceRulesSaveMeta) => Promise<void>
  onCancel: () => void
}) {
  const [mode, setMode] = useState<'grouped' | 'redline' | 'preview'>('grouped')
  const [keptDropped, setKeptDropped] = useState<Set<number>>(() => new Set())

  const proposedText = useMemo(() => assembleProposal(preview, keptDropped), [preview, keptDropped])
  const previewHtml = useMemo(() => renderStatic(proposedText), [proposedText])
  const priorHeadings = useMemo(() => existingHeadings(currentText), [currentText])
  const beforeStats = useMemo(() => countGuideStructure(currentText), [currentText])
  const afterStats = useMemo(() => countGuideStructure(proposedText), [proposedText])
  const reductionPct = currentText.length > 0 ? Math.round((1 - proposedText.length / currentText.length) * 100) : 0

  const toggleDropped = (index: number) => {
    setKeptDropped((current) => {
      const next = new Set(current)
      if (next.has(index)) next.delete(index)
      else next.add(index)
      return next
    })
  }

  const handleApply = async () => {
    const highlights: string[] = []
    for (const section of preview.sections) {
      for (const rule of section.rules) {
        if (rule.kind === 'merged' || rule.kind === 'tightened') {
          highlights.push(`${section.heading}: ${rule.changeNote}`)
        }
      }
    }
    for (let i = 0; i < preview.dropped.length; i++) {
      if (!keptDropped.has(i)) highlights.push(`Removed redundant rule: ${preview.dropped[i]!.reason}`)
    }
    await onApply(proposedText, {
      source: 'organized',
      title: preview.title,
      summary: preview.summary,
      highlights: highlights.slice(0, 8),
    })
  }

  return (
    <section className="sky-writing-review" aria-label="Review organized Style Guide">
      <div className="sky-writing-review-head">
        <div className="sky-writing-review-heading">
          <div className="sky-writing-review-title">
            <SparkIcon />
            <span>{preview.title}</span>
          </div>
          <p className="sky-writing-review-summary">{preview.summary}</p>
          <div className="sky-writing-review-stats">
            <span>
              {beforeStats.rules > 0 ? `${beforeStats.rules} rules → ` : ''}
              <strong>
                {afterStats.rules} {afterStats.rules === 1 ? 'rule' : 'rules'}
              </strong>{' '}
              across{' '}
              <strong>
                {afterStats.headings} {afterStats.headings === 1 ? 'heading' : 'headings'}
              </strong>
            </span>
            {reductionPct > 0 && <span className="sky-writing-stat-pill">{reductionPct}% shorter</span>}
          </div>
        </div>

        <SegmentedControl
          size="xs"
          value={mode}
          onChange={(value) => setMode(value as 'grouped' | 'redline' | 'preview')}
          data={[
            { value: 'grouped', label: 'Grouped diff' },
            { value: 'redline', label: 'Full redline' },
            { value: 'preview', label: 'Clean preview' },
          ]}
        />
      </div>

      {mode !== 'preview' && (
        <div className="sky-writing-review-subbar">
          <div className="sky-writing-diff-legend">
            <span className="sky-writing-diff-del">Removed</span>
            <span className="sky-writing-diff-ins">Added / tightened</span>
          </div>
        </div>
      )}

      <div className="sky-writing-review-body">
        {mode === 'grouped' && (
          <>
            {preview.sections.map((section, sectionIndex) => {
              const isNew = !priorHeadings.has(section.heading.trim().toLowerCase())
              return (
                <div key={sectionIndex} className="sky-writing-org-section">
                  <div className="sky-writing-org-section-head">
                    <h3>{section.heading}</h3>
                    {isNew && <span className="sky-writing-org-heading-badge">New heading</span>}
                  </div>
                  {section.rules.map((rule, ruleIndex) => {
                    const diffHtml =
                      rule.sources.length > 0
                        ? wordCharDiffHtml(rule.sources.join(' '), rule.text)
                        : inlineMarkdownHtml(rule.text)
                    return (
                      <div key={ruleIndex} className="sky-writing-org-rule" data-kind={rule.kind}>
                        <div className="sky-writing-org-rule-top">
                          <RenderedHtml className="sky-writing-org-rule-text sky-writing-diff-rich" html={diffHtml} />
                          <span className="sky-writing-org-tag" data-tone={rule.kind}>
                            {ruleTagLabel(rule.kind, rule.sources.length)}
                          </span>
                        </div>
                        <p className="sky-writing-org-note">{rule.changeNote}</p>
                        {rule.sources.length > 1 && (
                          <details className="sky-writing-org-sources">
                            <summary>Consolidated from {rule.sources.length} original rules</summary>
                            <ul className="sky-writing-org-source-list">
                              {rule.sources.map((source, idx) => (
                                <li key={idx}>{source}</li>
                              ))}
                            </ul>
                          </details>
                        )}
                      </div>
                    )
                  })}
                </div>
              )
            })}

            {preview.dropped.length > 0 && (
              <div className="sky-writing-org-dropped">
                <div className="sky-writing-org-dropped-head">
                  <span>Superseded or redundant ({preview.dropped.length - keptDropped.size})</span>
                  <span className="sky-writing-org-dropped-hint">
                    Nothing is silently dropped — keep any rule below
                  </span>
                </div>
                {preview.dropped.map((item, index) => {
                  const kept = keptDropped.has(index)
                  return (
                    <div key={index} className="sky-writing-org-dropped-row">
                      <div>
                        <div className="sky-writing-diff-rich sky-writing-org-dropped-text">
                          {kept ? item.original : <del>{item.original}</del>}
                        </div>
                        <p className="sky-writing-org-note">{kept ? 'Will be kept under ## General.' : item.reason}</p>
                      </div>
                      <Button size="compact-sm" disabled={busy} onClick={() => toggleDropped(index)}>
                        {kept ? 'Drop instead' : 'Keep rule'}
                      </Button>
                    </div>
                  )
                })}
              </div>
            )}
          </>
        )}

        {mode === 'redline' && <MarkdownDiffView fromText={currentText} toText={proposedText} />}

        {mode === 'preview' && <RenderedHtml className="sky-writing-preview-prose" html={previewHtml} />}
      </div>

      <div className="sky-writing-review-footer">
        <span className="sky-writing-review-foot-note">
          Applying saves a snapshot in <strong>History</strong> so you can compare or restore anytime.
        </span>
        <div className="sky-writing-inline-actions">
          <Button size="compact-sm" disabled={busy} onClick={onCancel}>
            Cancel
          </Button>
          <Button size="compact-sm" variant="primary" loading={busy} disabled={busy} onClick={() => void handleApply()}>
            Apply to Style Guide
          </Button>
        </div>
      </div>
    </section>
  )
}
