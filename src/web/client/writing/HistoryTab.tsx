import { Button, SegmentedControl, Select } from '@mantine/core'
import { useCallback, useEffect, useMemo, useState } from 'react'
import { createPortal } from 'react-dom'
import type { VoiceRules, VoiceRulesVersion, VoiceRulesVersionSource } from '#lib/writingVoice/types.ts'
import { renderStatic } from '../editor/wysiwyg/render.ts'
import { RenderedHtml } from '../lib/renderedHtml.tsx'
import { sinceLabel } from '../settings/settingsBlocks.tsx'
import { MarkdownDiffView } from './MarkdownDiffView.tsx'
import { countGuideStructure, wordDelta } from './rulesDiff.ts'
import { writingVoiceRequest } from './voiceApi.ts'

const SOURCE_LABELS: Record<VoiceRulesVersionSource, string> = {
  initial: 'Initial',
  manual: 'Manual save',
  learning: 'Learning',
  seeded: 'Seeded',
  organized: 'Organized',
  restored: 'Restored',
}

function UndoIcon() {
  return (
    <svg
      width="14"
      height="14"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="m8 4-5 5 5 5 M3 9h12a5.5 5.5 0 0 1 0 11h-5" />
    </svg>
  )
}

function ClockIcon() {
  return (
    <svg
      width="14"
      height="14"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <circle cx="12" cy="12" r="9" />
      <path d="M12 7v5l3 2" />
    </svg>
  )
}

export function HistoryTab({
  currentRevision,
  historyKey,
  railHost,
  onRestored,
}: {
  currentRevision: string
  historyKey: number
  railHost: HTMLElement | null
  onRestored: (saved: VoiceRules) => Promise<void>
}) {
  const [versions, setVersions] = useState<VoiceRulesVersion[] | null>(null)
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [compareBase, setCompareBase] = useState<string>('prev')
  const [displayMode, setDisplayMode] = useState<'diff' | 'snapshot'>('diff')
  const [changesOnly, setChangesOnly] = useState(true)
  const [narrowRailOpen, setNarrowRailOpen] = useState(false)
  const [restoring, setRestoring] = useState(false)
  const [error, setError] = useState('')
  const [note, setNote] = useState('')

  const load = useCallback(async () => {
    const data = await writingVoiceRequest<{ versions: VoiceRulesVersion[] }>('/history')
    setVersions(data.versions)
    setSelectedId((current) =>
      current && data.versions.some((entry) => entry.id === current) ? current : (data.versions[0]?.id ?? null),
    )
    setError('')
  }, [])

  useEffect(() => {
    void load().catch((problem: unknown) =>
      setError(problem instanceof Error ? problem.message : 'Style Guide history could not be loaded.'),
    )
  }, [load, historyKey])

  useEffect(() => {
    if (!narrowRailOpen) return
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setNarrowRailOpen(false)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [narrowRailOpen])

  // Precompute adjacent version word deltas once per history load.
  const deltas = useMemo(() => {
    if (!versions) return new Map<string, { added: number; removed: number }>()
    const map = new Map<string, { added: number; removed: number }>()
    for (let i = 0; i < versions.length - 1; i++) {
      map.set(versions[i]!.id, wordDelta(versions[i + 1]!.text, versions[i]!.text))
    }
    return map
  }, [versions])

  const selectedIdx = versions
    ? Math.max(
        0,
        versions.findIndex((entry) => entry.id === selectedId),
      )
    : 0
  const selected = versions?.[selectedIdx] ?? null
  const previous = versions?.[selectedIdx + 1] ?? null
  const snapshotHtml = useMemo(() => (selected ? renderStatic(selected.text) : ''), [selected?.text])

  if (!versions) {
    return (
      <div className="sky-writing-stack">
        {error ? (
          <p role="alert" className="sky-writing-error">
            {error}
          </p>
        ) : (
          <p className="sky-set-note" role="status">
            Loading Style Guide history…
          </p>
        )}
      </div>
    )
  }

  if (!selected) {
    return <p className="sky-set-note">No Style Guide snapshots saved yet.</p>
  }

  let fromEntry: VoiceRulesVersion | null = previous
  let toEntry: VoiceRulesVersion = selected
  let compareLabel = previous ? `v${previous.version} → v${selected.version}` : `v${selected.version} (baseline)`

  if (compareBase === 'to-current' && selectedIdx > 0) {
    fromEntry = selected
    toEntry = versions[0]!
    compareLabel = `v${selected.version} → Current (v${toEntry.version})`
  } else if (compareBase !== 'prev' && compareBase !== 'to-current') {
    const custom = versions.find((entry) => entry.id === compareBase)
    if (custom && custom.id !== selected.id) {
      fromEntry = custom.version < selected.version ? custom : selected
      toEntry = custom.version < selected.version ? selected : custom
      compareLabel = `v${fromEntry.version} → v${toEntry.version}`
    }
  }

  const compareOptions = [
    ...(previous
      ? [{ value: 'prev', label: `Change in v${selected.version} (v${previous.version} → v${selected.version})` }]
      : []),
    ...(selectedIdx > 0
      ? [{ value: 'to-current', label: `Evolution to Current (v${selected.version} → v${versions[0]!.version})` }]
      : []),
    ...versions
      .filter((entry) => entry.id !== selected.id && entry.id !== previous?.id)
      .map((entry) => ({ value: entry.id, label: `Compare with v${entry.version} (${entry.title})` })),
  ]

  const effectiveCompareValue = compareOptions.some((opt) => opt.value === compareBase)
    ? compareBase
    : (compareOptions[0]?.value ?? '')

  const selectedStats = countGuideStructure(selected.text)

  const handleSelect = (entry: VoiceRulesVersion, index: number) => {
    setSelectedId(entry.id)
    setCompareBase(index === versions.length - 1 && versions.length > 1 ? 'to-current' : 'prev')
    setNarrowRailOpen(false)
    setNote('')
    setError('')
  }

  const handleRestore = async () => {
    if (restoring || !selected || selectedIdx === 0) return
    setRestoring(true)
    setError('')
    setNote('')
    try {
      const result = await writingVoiceRequest<{ rules: VoiceRules; version: VoiceRulesVersion }>(
        `/history/${encodeURIComponent(selected.id)}/restore`,
        'POST',
        { revision: currentRevision || versions[0]!.revision },
      )
      await onRestored(result.rules)
      await load()
      setSelectedId(result.version.id)
      setCompareBase('prev')
      setNote(`Restored v${selected.version} as v${result.version.version}.`)
    } catch (problem) {
      setError(problem instanceof Error ? problem.message : 'Sky could not restore that version.')
    } finally {
      setRestoring(false)
    }
  }

  const railNode = (
    <aside
      className="sky-rail sky-writing-rail"
      data-narrow-open={narrowRailOpen ? 'true' : 'false'}
      aria-label="Style Guide version history"
    >
      <div className="sky-writing-rail-top">
        <h2 className="sky-rail-sec-h">
          Versions <span className="sky-rail-count">{versions.length}</span>
        </h2>
        <span className="sky-writing-rail-order">Newest first</span>
        <Button size="compact-sm" className="sky-writing-rail-close" onClick={() => setNarrowRailOpen(false)}>
          Done
        </Button>
      </div>

      <p className="sky-writing-rail-note">Select a saved version to see how your writing style evolved.</p>

      <div className="sky-writing-rail-list" role="list" aria-label="Style Guide versions">
        {versions.map((entry, idx) => {
          const delta = deltas.get(entry.id)
          return (
            <button
              key={entry.id}
              type="button"
              className="sky-writing-rail-ver"
              aria-current={entry.id === selected.id ? 'true' : undefined}
              onClick={() => handleSelect(entry, idx)}
            >
              <div className="sky-writing-rail-ver-top">
                <span className="sky-writing-rail-ver-num">
                  v{entry.version}
                  {idx === 0 && <span className="sky-writing-current-pill">Current</span>}
                </span>
                <span className="sky-writing-rail-ver-when">{sinceLabel(entry.created)}</span>
              </div>
              <div className="sky-writing-rail-ver-title">{entry.title}</div>
              <div className="sky-writing-rail-ver-meta">
                <span>{SOURCE_LABELS[entry.source]}</span>
                {delta ? (
                  <span className="sky-writing-rail-delta">
                    <span className="pos">+{delta.added}w</span>
                    <span className="neg">−{delta.removed}w</span>
                  </span>
                ) : (
                  <span>Baseline</span>
                )}
              </div>
            </button>
          )
        })}
      </div>

      <div className="sky-writing-rail-foot">
        Every save, merged learning batch, and cleanup pass is captured automatically. Restoring creates a new version —
        nothing is lost.
      </div>
    </aside>
  )

  return (
    <div className="sky-writing-stack">
      {railHost ? createPortal(railNode, railHost) : railNode}

      {error && (
        <p role="alert" className="sky-writing-error">
          {error}
        </p>
      )}
      {note && (
        <p role="status" className="sky-writing-notice">
          {note}
        </p>
      )}

      <section className="sky-writing-history-card" aria-label="Version diff viewer">
        <div className="sky-writing-history-head">
          <div className="sky-writing-history-row">
            <div>
              <h2 className="sky-writing-history-title">
                v{selected.version} · {selected.title}
              </h2>
              <p className="sky-writing-history-sub">
                {sinceLabel(selected.created)} · {selectedStats.rules} {selectedStats.rules === 1 ? 'rule' : 'rules'}
                {selectedStats.headings > 0
                  ? ` across ${selectedStats.headings} ${selectedStats.headings === 1 ? 'heading' : 'headings'}`
                  : ''}{' '}
                · Showing <strong>{compareLabel}</strong>
              </p>
            </div>
            <div className="sky-writing-history-actions">
              <Button
                size="compact-sm"
                className="sky-writing-versions-btn"
                leftSection={<ClockIcon />}
                onClick={() => setNarrowRailOpen(true)}
              >
                Versions ({versions.length})
              </Button>
              {selectedIdx > 0 && (
                <Button
                  size="compact-sm"
                  leftSection={<UndoIcon />}
                  loading={restoring}
                  disabled={restoring}
                  onClick={() => void handleRestore()}
                >
                  Restore v{selected.version}
                </Button>
              )}
            </div>
          </div>

          {(selected.summary || (selected.highlights && selected.highlights.length > 0)) && (
            <div className="sky-writing-history-summary">
              {selected.summary && <p className="sky-writing-history-summary-text">{selected.summary}</p>}
              {selected.highlights && selected.highlights.length > 0 && (
                <ul className="sky-writing-history-highlights">
                  {selected.highlights.map((item, idx) => (
                    <li key={idx}>{item}</li>
                  ))}
                </ul>
              )}
            </div>
          )}

          {versions.length > 1 && (
            <div className="sky-writing-history-row">
              <div className="sky-writing-compare-wrap">
                <Select
                  size="sm"
                  aria-label="Compare versions"
                  allowDeselect={false}
                  value={effectiveCompareValue}
                  data={compareOptions}
                  onChange={(value) => value && setCompareBase(value)}
                />
              </div>

              <SegmentedControl
                size="xs"
                value={displayMode}
                onChange={(value) => setDisplayMode(value as 'diff' | 'snapshot')}
                data={[
                  { value: 'diff', label: 'Diff' },
                  { value: 'snapshot', label: 'Snapshot' },
                ]}
              />
            </div>
          )}
        </div>

        {displayMode === 'diff' && fromEntry && (
          <div className="sky-writing-history-subbar">
            <div className="sky-writing-diff-legend">
              <span className="sky-writing-diff-del">Removed</span>
              <span className="sky-writing-diff-ins">Added</span>
            </div>
            <SegmentedControl
              size="xs"
              value={changesOnly ? 'changes' : 'full'}
              onChange={(value) => setChangesOnly(value === 'changes')}
              data={[
                { value: 'changes', label: 'Changes only' },
                { value: 'full', label: 'Full guide' },
              ]}
            />
          </div>
        )}

        <div className="sky-writing-history-body">
          {displayMode === 'snapshot' || !fromEntry ? (
            <RenderedHtml className="sky-writing-preview-prose" html={snapshotHtml} />
          ) : (
            <MarkdownDiffView
              fromText={fromEntry.text}
              toText={toEntry.text}
              changesOnly={changesOnly}
              onShowFull={() => setChangesOnly(false)}
            />
          )}
        </div>
      </section>
    </div>
  )
}
