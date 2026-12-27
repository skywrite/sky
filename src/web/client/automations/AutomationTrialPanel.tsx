import { useMemo } from 'react'
import type { AutomationTrialResult } from '#lib/automations/trial.ts'
import { renderStatic } from '../editor/wysiwyg/render.ts'
import { RenderedHtml } from '../lib/renderedHtml.tsx'

function renderMarkdown(raw: string): string | null {
  try {
    return renderStatic(raw)
  } catch {
    return null
  }
}

function outcomeHeading(outcome: AutomationTrialResult['outcome']): string {
  if (outcome === 'acted') return 'Sample ready'
  if (outcome === 'nothing') return 'Quiet run — nothing stood out'
  if (outcome === 'failed') return 'Trial stopped'
  return 'Validated — not simulated'
}

function SampleDraftCard({ sample }: { sample: AutomationTrialResult['samples'][number] }) {
  const draftHtml = useMemo(() => renderMarkdown(sample.draft), [sample.draft])
  return (
    <div className="sky-auto-trial-sample">
      <div className="sky-auto-trial-sample-head">
        <strong>{sample.title}</strong>
        <span className="sky-mini">Preview only → {sample.destination}</span>
      </div>
      {sample.summary && <p className="sky-auto-trial-sample-summary">{sample.summary}</p>}
      {draftHtml ? (
        <RenderedHtml className="sky-body sky-rendered sky-auto-trial-draft" html={draftHtml} />
      ) : (
        <pre className="sky-auto-file">{sample.draft}</pre>
      )}
      <div className="sky-auto-trial-sources">
        <span>Sources:</span> {sample.sources.join(', ')}
      </div>
    </div>
  )
}

/**
 * Isolated result of a safe trial run.
 * Preserves text selection via `RenderedHtml`, names checked/failed sources,
 * displays sample drafts without writing them, and calls out anything untested.
 */
export function AutomationTrialPanel({
  result,
  error,
  compact,
  onDismiss,
}: {
  result: AutomationTrialResult | null
  error: string | null
  compact?: boolean
  onDismiss?: () => void
}) {
  if (!result && !error) return null

  return (
    <section
      className="sky-auto-trial"
      data-tone={error ? 'failed' : result?.outcome}
      data-compact={compact || undefined}
      aria-label="Trial Result"
    >
      <div className="sky-auto-trial-head">
        <span className="sky-auto-trial-badge">{error ? 'Trial failed' : outcomeHeading(result!.outcome)}</span>
        {result && result.limits.durationMs >= 0 && (
          <span className="sky-mini">
            {result.limits.durationMs < 1000
              ? `${result.limits.durationMs}ms`
              : `${(result.limits.durationMs / 1000).toFixed(1)}s`}
            {result.limits.costUsd > 0 ? ` · $${result.limits.costUsd.toFixed(4)}` : ''}
          </span>
        )}
        {onDismiss && (
          <button type="button" className="sky-showlink" onClick={onDismiss}>
            Hide
          </button>
        )}
      </div>

      {error ? (
        <p className="sky-auto-problem" role="alert" style={{ margin: 0 }}>
          {error}
        </p>
      ) : (
        result && (
          <>
            <p className="sky-auto-trial-summary" role={result.outcome === 'failed' ? 'alert' : 'status'}>
              {result.summary}
            </p>

            {result.checkedSources.length > 0 && (
              <div className="sky-auto-trial-meta">
                <strong>Checked sources:</strong> {result.checkedSources.join(', ')}
              </div>
            )}

            {result.failedSources.length > 0 && (
              <div className="sky-auto-trial-block" data-tone="failed">
                <strong>Sources needing attention</strong>
                <ul className="sky-auto-notice-list">
                  {result.failedSources.map((entry, idx) => (
                    <li key={`${entry.source}-${idx}`}>
                      <strong>{entry.source}:</strong> {entry.reason}
                    </li>
                  ))}
                </ul>
              </div>
            )}

            {result.samples.length > 0 && (
              <div className="sky-auto-trial-samples">
                {result.samples.map((sample) => (
                  <SampleDraftCard key={sample.key} sample={sample} />
                ))}
              </div>
            )}

            {result.untested.length > 0 && (
              <div className="sky-auto-trial-block" data-tone="warn">
                <strong>What Was Not Tested</strong>
                <ul className="sky-auto-notice-list">
                  {result.untested.map((entry, idx) => (
                    <li key={`${entry.run}-${idx}`}>
                      <strong>{entry.run}:</strong> {entry.reason}
                    </li>
                  ))}
                </ul>
              </div>
            )}

            <div className="sky-auto-trial-foot">
              Protected during trial — nothing was published, saved to your notebook, or added to delivery history.
            </div>
          </>
        )
      )}
    </section>
  )
}
