import { Button, Drawer, TextInput } from '@mantine/core'
import { useMemo, useState } from 'react'
import type { AutomationProposal, AutomationSources } from '#lib/automations/setupTypes.ts'
import type { AutomationTrialResult } from '#lib/automations/trial.ts'
import type { AutomationDraft } from '../../../service/handler/automations/drafts.ts'
import { renderStatic } from '../editor/wysiwyg/render.ts'
import { RenderedHtml } from '../lib/renderedHtml.tsx'
import { RailToggle } from '../shell/railToggle.tsx'
import { AutomationTrialPanel } from './AutomationTrialPanel.tsx'

function renderMarkdown(raw: string): string | null {
  try {
    return renderStatic(raw)
  } catch {
    return null
  }
}

function SourcesEditor({
  sources,
  disabled,
  onChange,
}: {
  sources: AutomationSources
  disabled: boolean
  onChange: (next: AutomationSources) => void
}) {
  const [editing, setEditing] = useState(false)
  const [input, setInput] = useState('')
  const [bucket, setBucket] = useState<'include' | 'exclude' | 'setupOnly'>('include')

  const add = () => {
    const value = input.trim()
    if (!value) return
    const next: AutomationSources = {
      include: sources.include.filter((s) => s !== value),
      exclude: sources.exclude.filter((s) => s !== value),
      setupOnly: sources.setupOnly.filter((s) => s !== value),
    }
    next[bucket] = [...next[bucket], value]
    onChange(next)
    setInput('')
  }

  const remove = (from: 'include' | 'exclude' | 'setupOnly', value: string) => {
    onChange({
      ...sources,
      [from]: sources[from].filter((item) => item !== value),
    })
  }

  const hasAny = sources.include.length > 0 || sources.exclude.length > 0 || sources.setupOnly.length > 0

  return (
    <div className="sky-auto-rail-item">
      <div className="sky-auto-rail-head">
        <span className="sky-auto-rail-label">Sources</span>
        <button type="button" className="sky-showlink" disabled={disabled} onClick={() => setEditing((v) => !v)}>
          {editing ? 'Done' : hasAny ? 'Edit' : 'Add'}
        </button>
      </div>
      {!hasAny && !editing && <div className="sky-auto-rail-sub">Default command sources</div>}
      {sources.include.length > 0 && (
        <div className="sky-auto-rail-sub">
          <strong>Future runs:</strong>{' '}
          {sources.include.map((s) => (
            <span key={s} className="sky-auto-source-chip">
              {s}
              {editing && (
                <button type="button" aria-label={`Remove ${s}`} onClick={() => remove('include', s)}>
                  ×
                </button>
              )}
            </span>
          ))}
        </div>
      )}
      {sources.exclude.length > 0 && (
        <div className="sky-auto-rail-sub">
          <strong>Excluded:</strong>{' '}
          {sources.exclude.map((s) => (
            <span key={s} className="sky-auto-source-chip" data-excluded="true">
              {s}
              {editing && (
                <button type="button" aria-label={`Remove ${s}`} onClick={() => remove('exclude', s)}>
                  ×
                </button>
              )}
            </span>
          ))}
        </div>
      )}
      {sources.setupOnly.length > 0 && (
        <div className="sky-auto-rail-sub">
          <strong>Setup only:</strong>{' '}
          {sources.setupOnly.map((s) => (
            <span key={s} className="sky-auto-source-chip">
              {s}
              {editing && (
                <button type="button" aria-label={`Remove ${s}`} onClick={() => remove('setupOnly', s)}>
                  ×
                </button>
              )}
            </span>
          ))}
        </div>
      )}
      {editing && (
        <div className="sky-auto-source-add">
          <div className="sky-auto-source-modes">
            {(['include', 'exclude', 'setupOnly'] as const).map((mode) => (
              <button
                key={mode}
                type="button"
                className="sky-auto-source-mode"
                data-active={bucket === mode}
                onClick={() => setBucket(mode)}
              >
                {mode === 'include' ? 'Future runs' : mode === 'exclude' ? 'Exclude' : 'Setup only'}
              </button>
            ))}
          </div>
          <div className="sky-auto-source-row">
            <TextInput
              size="sm"
              placeholder="Folder, feed, or note…"
              value={input}
              disabled={disabled}
              onChange={(event) => setInput(event.currentTarget.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter') {
                  event.preventDefault()
                  add()
                }
              }}
            />
            <Button size="sm" disabled={disabled || !input.trim()} onClick={add}>
              Add
            </Button>
          </div>
        </div>
      )}
    </div>
  )
}

export function AutomationDraftRail({
  draft,
  revision,
  compact,
  busy,
  trying,
  saving,
  error,
  trialResult,
  trialError,
  scheduleLabel,
  titleOf,
  onClose,
  onCustomize,
  onTry,
  onClearTrial,
  onApprove,
  onRestore,
  onSourcesChange,
}: {
  draft: AutomationDraft
  revision: number
  compact: boolean
  busy: boolean
  trying: boolean
  saving: boolean
  error: string | null
  trialResult: AutomationTrialResult | null
  trialError: string | null
  scheduleLabel: (trigger: string, frame: string) => string
  titleOf: (name: string) => string
  onClose: () => void
  onCustomize: () => void
  onTry: () => void
  onClearTrial: () => void
  onApprove: () => void
  onRestore: (proposal: AutomationProposal) => void
  onSourcesChange: (sources: AutomationSources) => void
}) {
  const [fileOpen, setFileOpen] = useState(false)
  const proposal = draft.proposal
  const briefHtml = useMemo(() => (proposal?.brief ? renderMarkdown(proposal.brief) : null), [proposal?.brief])
  const earlier = proposal ? draft.proposals.slice(0, -1) : draft.proposals

  const body = (
    <div className="sky-plan-scroll sky-auto-rail">
      {proposal ? (
        <>
          <div className="sky-auto-rail-item">
            <div className="sky-auto-rail-head">
              <span className="sky-auto-rail-label">Name</span>
              <span className="sky-mini">automations/{proposal.name}.md</span>
            </div>
            <div className="sky-auto-rail-val">{titleOf(proposal.name)}</div>
          </div>

          <div className="sky-auto-rail-item">
            <span className="sky-auto-rail-label">Schedule</span>
            <div className="sky-auto-rail-val">{scheduleLabel(proposal.trigger, proposal.frame)}</div>
            {proposal.until && <div className="sky-auto-rail-sub">Until {proposal.until}</div>}
          </div>

          <div className="sky-auto-rail-item">
            <span className="sky-auto-rail-label">Runs</span>
            <ol className="sky-auto-command-list">
              {proposal.commands.map((command, index) => (
                <li key={`${index}-${command.run}`}>
                  <span>{command.run}</span>
                  {Object.keys(command.args).length > 0 && (
                    <small>
                      {Object.entries(command.args)
                        .map(([k, v]) => `${k}: ${String(v)}`)
                        .join(' · ')}
                    </small>
                  )}
                </li>
              ))}
            </ol>
          </div>

          {proposal.brief && (
            <div className="sky-auto-rail-item">
              <span className="sky-auto-rail-label">Brief</span>
              {briefHtml ? (
                <RenderedHtml className="sky-body sky-rendered sky-auto-rail-brief" html={briefHtml} />
              ) : (
                <div className="sky-auto-rail-sub">{proposal.brief}</div>
              )}
            </div>
          )}

          <div className="sky-auto-rail-item">
            <button type="button" className="sky-showlink" onClick={() => setFileOpen((open) => !open)}>
              {fileOpen ? '▾' : '▸'} The whole file
            </button>
            {fileOpen && <pre className="sky-auto-file">{proposal.contents.trimEnd()}</pre>}
          </div>

          {(trialResult || trialError) && (
            <div className="sky-auto-rail-item">
              <AutomationTrialPanel compact result={trialResult} error={trialError} onDismiss={onClearTrial} />
            </div>
          )}
        </>
      ) : (
        <div className="sky-auto-rail-item">
          <span className="sky-auto-rail-label">Status</span>
          <div className="sky-auto-rail-val">
            {draft.gaps.length > 0
              ? 'Waiting on unmet requirements'
              : 'Drafting — answer the question or configure manually'}
          </div>
          {draft.understanding && <div className="sky-auto-rail-sub">{draft.understanding}</div>}
        </div>
      )}

      <SourcesEditor sources={draft.sources} disabled={busy} onChange={onSourcesChange} />

      {earlier.length > 0 && (
        <div className="sky-auto-rail-item">
          <details className="sky-auto-history-details">
            <summary>Earlier proposals ({earlier.length})</summary>
            <div className="sky-auto-history-list">
              {earlier
                .slice()
                .reverse()
                .map((version, idx) => (
                  <div key={`${version.draftRevision}-${idx}`} className="sky-auto-history-row">
                    <div>
                      <strong>{titleOf(version.name)}</strong> · {scheduleLabel(version.trigger, version.frame)}
                      <div className="sky-auto-rail-sub">v{version.draftRevision}</div>
                    </div>
                    <button type="button" className="sky-showlink" disabled={busy} onClick={() => onRestore(version)}>
                      Restore
                    </button>
                  </div>
                ))}
            </div>
          </details>
        </div>
      )}
    </div>
  )

  const footer = (
    <div className="sky-plan-footer sky-auto-rail-footer">
      {error && (
        <p role="alert" className="sky-auto-problem">
          {error}
        </p>
      )}
      <div className="sky-auto-rail-actions">
        <Button size="sm" onClick={onCustomize} disabled={busy}>
          Customize
        </Button>
        {proposal && (
          <Button size="sm" onClick={onTry} disabled={busy} loading={trying}>
            {trying ? 'Trying…' : 'Try it'}
          </Button>
        )}
        <Button variant="primary" size="sm" onClick={onApprove} disabled={busy || !proposal} loading={saving}>
          {saving ? 'Saving…' : draft.revise ? 'Apply' : 'Turn it on'}
        </Button>
      </div>
    </div>
  )

  if (compact) {
    return (
      <Drawer
        opened
        position="bottom"
        size="80dvh"
        onClose={onClose}
        title={revision > 0 ? `Draft · v${revision}` : 'Draft'}
        classNames={{ content: 'sky-plan-drawer', body: 'sky-plan-drawer-body', header: 'sky-plan-drawer-head' }}
      >
        <div className="sky-plan-content">
          {body}
          {footer}
        </div>
      </Drawer>
    )
  }

  return (
    <aside className="sky-plan-panel" aria-label="Automation Draft">
      <header>
        <h2>Draft</h2>
        <div className="sky-auto-rail-header-right">
          {revision > 0 && <span className="sky-count">v{revision}</span>}
          <RailToggle open onClick={onClose} />
        </div>
      </header>
      {body}
      {footer}
    </aside>
  )
}
