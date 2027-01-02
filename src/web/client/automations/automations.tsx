import { ActionIcon, Button, Modal, SegmentedControl, Switch, Textarea } from '@mantine/core'
import { Fragment, type KeyboardEvent, useEffect, useMemo, useRef, useState } from 'react'
import type { AutomationSetup } from '#lib/automations/setupTypes.ts'
import type { AutomationTrialResult } from '#lib/automations/trial.ts'
import type { AutomationCommandStep } from '#shared/models/Automation/mod.ts'
import { PlainDate } from '#universal/dates/nbdt/mod.ts'
import type { AutomationDraftSummary } from '../../../service/handler/automations/drafts.ts'
import { ObjectHistory } from '../conversation/ObjectHistory.tsx'
import { renderStatic } from '../editor/wysiwyg/render.ts'
import { fileHref } from '../explorer/explorer.tsx'
import { RenderedHtml } from '../lib/renderedHtml.tsx'
import { inPlace } from '../shell/inPlace.ts'
import { AutomationBuilder, automationRequest } from './automationBuilder.tsx'
import { AutomationTrialPanel } from './AutomationTrialPanel.tsx'
import { NewAutomationFlow } from './NewAutomationFlow.tsx'
import { automationDetailHref, automationsHref, newAutomationHref } from './routes.ts'
import {
  AUTOMATIONS_CHANGED,
  notifyAutomationsChanged,
  useAutomationDraft,
  useAutomationDrafts,
} from './useAutomationDraft.ts'
import './automations.css'

/**
 * Automations — the machine's own jobs.
 *
 * Overview lists unfinished drafts (In Progress) and declared charters (Running for You).
 * Creating or revising an automation uses durable drafts backed by the automation setup
 * service and shared validation gate; approving binds to the reviewed revision so stale
 * writes cannot restore an older schedule and retries return the same saved routine.
 */

// -----------------------------------------------------------------------------
// What the service knows about the automations
// -----------------------------------------------------------------------------

export interface AutomationLastRun {
  utc: string
  /** `YYYY-MM-DD HH:MM` on the charter's own clock */
  clock: string
  outcome: 'acted' | 'nothing' | 'failed'
  target?: string
  lateMinutes?: number
  message?: string
}

export interface AutomationRow {
  name: string
  kind?: 'personal' | 'system'
  run: string
  commands?: AutomationCommandStep[]
  /** As written: "every 5m", "EVERY-WEEKDAY 07:15", "06:00, 11:00" */
  trigger: string
  /** "elapsed" for every:, else "local" or an IANA zone */
  frame: string
  state: 'active' | 'paused' | 'expired'
  due: boolean
  brief: string
  unknownKeys: string[]
  /** The charter's path relative to the automations directory */
  file: string
  managed?: boolean
  /** Recent runs, newest first */
  runs: AutomationLastRun[]
  lastRun?: AutomationLastRun
}

export interface AutomationsReport {
  rows: AutomationRow[]
  charterErrors: { path: string; error: string }[]
  stateError?: string
  dir: string
}

/** The report, refreshed on focus, once a runner tick, and after any write. */
export function useAutomations(): { report: AutomationsReport | null; refresh: () => void } {
  const [report, setReport] = useState<AutomationsReport | null>(null)
  useEffect(() => {
    let alive = true
    const read = () =>
      fetch('/automations/_api/status')
        .then((r) => (r.ok ? r.json() : null))
        .then((body) => alive && body && setReport(body as AutomationsReport))
        .catch(() => {})
    void read()
    window.addEventListener('focus', read)
    window.addEventListener(AUTOMATIONS_CHANGED, read)
    const timer = setInterval(read, 60_000)
    return () => {
      alive = false
      clearInterval(timer)
      window.removeEventListener('focus', read)
      window.removeEventListener(AUTOMATIONS_CHANGED, read)
    }
  }, [])
  return { report, refresh: notifyAutomationsChanged }
}

async function postStatus(name: string, status: 'active' | 'paused'): Promise<boolean> {
  try {
    const response = await fetch(`/automations/_api/automation/${encodeURIComponent(name)}/status`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ status }),
    })
    return response.ok
  } catch {
    return false
  }
}

async function postRun(name: string): Promise<{ outcome: string; message?: string } | null> {
  try {
    const response = await fetch(`/automations/_api/automation/${encodeURIComponent(name)}/run`, { method: 'POST' })
    if (!response.ok) return null
    return (await response.json()) as { outcome: string; message?: string }
  } catch {
    return null
  }
}

/** A model-drafted charter, validated on the service and not yet written */
export interface DraftWire {
  name: string
  contents: string
  run: string
  commands?: AutomationCommandStep[]
  trigger: string
  frame: string
  brief: string
  revised: boolean
  args?: Record<string, unknown>
  until?: string
}

// -----------------------------------------------------------------------------
// Words — the wire carries the charter's own grammar; the page speaks person
// -----------------------------------------------------------------------------

/** "atlas-prices" reads as "Atlas prices" */
export function titleOf(name: string): string {
  const words = name.replace(/[-_]+/g, ' ').trim()
  return words ? words[0]!.toUpperCase() + words.slice(1) : name
}

const DAY_WORDS: Record<string, string> = {
  'EVERY-DAY': 'Every day',
  'EVERY-WEEKDAY': 'Weekdays',
  'EVERY-WEEKEND': 'Weekends',
  'EVERY-MON': 'Mondays',
  'EVERY-TUE': 'Tuesdays',
  'EVERY-WED': 'Wednesdays',
  'EVERY-THU': 'Thursdays',
  'EVERY-FRI': 'Fridays',
  'EVERY-SAT': 'Saturdays',
  'EVERY-SUN': 'Sundays',
}

const UNIT_WORDS: Record<string, [string, string]> = {
  s: ['second', 'seconds'],
  m: ['minute', 'minutes'],
  h: ['hour', 'hours'],
  d: ['day', 'days'],
  w: ['week', 'weeks'],
}

/** "06:05" → "6:05"; extended hours stay as filed */
function timeWords(time: string): string {
  return time.replace(/^0(\d:)/, '$1')
}

/** The zone's city — "America/New_York" → "New York" */
function zoneWords(zone: string): string {
  return zone.split('/').pop()?.replace(/_/g, ' ') ?? zone
}

type AtEntry = { pattern: string; time: string }

function atEntries(trigger: string): AtEntry[] {
  return trigger.split(', ').map((entry) => {
    const parts = entry.split(' ')
    if (parts.length === 1) return { pattern: 'EVERY-DAY', time: timeWords(parts[0]!) }
    return { pattern: parts[0]!, time: timeWords(parts[1]!) }
  })
}

/**
 * The trigger in words. Anything the small vocabulary here doesn't cover —
 * biweekly patterns, monthly days — shows as written, which is still words.
 */
export function scheduleWords(trigger: string, frame: string): string {
  if (trigger.startsWith('every ')) {
    const match = /^every (\d+)([a-z]+)$/.exec(trigger)
    const unit = match && UNIT_WORDS[match[2]!]
    const spoken = unit ? `every ${match[1]} ${Number(match[1]) === 1 ? unit[0] : unit[1]}` : trigger
    return spoken.replace(/^every 1 (\w+)$/, 'every $1')
  }

  const entries = atEntries(trigger)
  const patterns = new Set(entries.map((e) => e.pattern))
  const zone = frame !== 'local' && frame !== 'elapsed' ? ` · ${zoneWords(frame)}` : ''

  // One shared day: "Weekdays at 7:15", or "6:00 · 11:00 · 16:00 · 21:00" daily.
  if (patterns.size === 1) {
    const day = DAY_WORDS[entries[0]!.pattern] ?? entries[0]!.pattern
    const times = entries.map((e) => e.time).join(' · ')
    if (entries[0]!.pattern === 'EVERY-DAY' && entries.length > 1) return times + zone
    return `${day} at ${times}${zone}`
  }
  return entries.map((e) => `${DAY_WORDS[e.pattern] ?? e.pattern} ${e.time}`).join(' · ') + zone
}

/** The shortest true label for a sidebar row: "7:00", "4×/day", "5m", "paused" */
export function sidebarMeta(row: AutomationRow): string {
  if (row.state !== 'active') return row.state
  if (row.trigger.startsWith('every ')) return row.trigger.slice('every '.length)
  const entries = atEntries(row.trigger)
  if (entries.length === 1) return entries[0]!.time
  const daily = entries.every((e) => e.pattern === 'EVERY-DAY')
  return `${entries.length}×${daily ? '/day' : ''}`
}

/** "2026-08-31 16:00" → "today 16:00", against the viewer's calendar */
function whenWords(clock: string): string {
  const [date, time = ''] = clock.split(' ')
  const today = PlainDate.today()
  if (date === today.ymd) return `today ${timeWords(time)}`
  if (date === today.addDays(-1).ymd) return `yesterday ${timeWords(time)}`
  return `${date?.slice(5) ?? ''} ${timeWords(time)}`
}

function outcomeWords(run: AutomationLastRun): string {
  if (run.outcome === 'failed') return "couldn't run"
  if (run.outcome === 'nothing') return 'nothing to do'
  return 'ran'
}

function lastRunWords(run: AutomationLastRun): string {
  return `${whenWords(run.clock)} · ${outcomeWords(run)}`
}

/** A reply's markdown as HTML — null on any rendering failure, leaving the raw text to stand. */
function renderMarkdown(raw: string): string | null {
  try {
    return renderStatic(raw)
  } catch {
    return null
  }
}

// -----------------------------------------------------------------------------
// The overview
// -----------------------------------------------------------------------------

function dotTone(row: AutomationRow): string | undefined {
  if (row.state !== 'active') return undefined
  if (row.lastRun?.outcome === 'failed') return 'failed'
  return 'done'
}

/** The one direct control a row carries: on or off, written into the file. */
function StatusSwitch({ row, refresh }: { row: AutomationRow; refresh: () => void }) {
  const [busy, setBusy] = useState(false)
  const on = row.state !== 'paused'
  return (
    <Switch
      size="md"
      color="green"
      checked={on}
      disabled={busy}
      aria-label={`${titleOf(row.name)} ${on ? 'on' : 'off'}`}
      onChange={() => {
        setBusy(true)
        void postStatus(row.name, on ? 'paused' : 'active')
          .then(refresh)
          .finally(() => setBusy(false))
      }}
    />
  )
}

function Row({ row, onOpen, refresh }: { row: AutomationRow; onOpen: (name: string) => void; refresh: () => void }) {
  // The brief often opens with a markdown heading; its text is the line to show.
  const briefLine = (row.brief.split('\n').find((line) => line.trim()) ?? '').replace(/^#+\s*/, '')
  const lastTone = row.lastRun?.outcome === 'failed' ? 'failed' : undefined
  const href = automationDetailHref(row.name)
  return (
    <div className="sky-auto-row">
      <span className="sky-run-dot">
        <span className="sky-dot" data-tone={dotTone(row)} />
      </span>
      <a
        href={href}
        className="sky-auto-txt sky-auto-row-link"
        onClick={(event) => inPlace(event, () => onOpen(row.name))}
      >
        <span className="sky-auto-name">
          {titleOf(row.name)}
          {row.kind === 'system' && <span className="sky-count"> · system</span>}
        </span>
        {briefLine && <span className="sky-auto-sub">{briefLine}</span>}
        {row.lastRun?.message && <span className="sky-auto-sub sky-auto-note">{row.lastRun.message}</span>}
        {row.unknownKeys.length > 0 && (
          <span className="sky-auto-sub sky-auto-warn">nothing reads: {row.unknownKeys.join(', ')}</span>
        )}
      </a>
      <span className="sky-auto-when">
        {row.state === 'active' ? scheduleWords(row.trigger, row.frame) : row.state}
        <span className="sky-auto-last" data-tone={lastTone}>
          {row.due ? 'due — runs within a minute' : row.lastRun ? lastRunWords(row.lastRun) : 'never run'}
        </span>
      </span>
      <StatusSwitch row={row} refresh={refresh} />
    </div>
  )
}

function CharterErrors({ report }: { report: AutomationsReport }) {
  if (!report.charterErrors.length) return null
  return (
    <section className="sky-block">
      <div className="sky-block-head">
        Couldn't be read
        <span className="sky-spacer" />
        <span className="sky-count">{report.charterErrors.length}</span>
      </div>
      <div className="sky-block-pad">
        {report.charterErrors.map((problem) => (
          <div key={problem.path} className="sky-auto-row">
            <span className="sky-run-dot">
              <span className="sky-dot" data-tone="failed" />
            </span>
            <span className="sky-auto-txt">
              <span className="sky-auto-name">{problem.path.split('/').pop()}</span>
              <span className="sky-auto-sub">{problem.error}</span>
            </span>
          </div>
        ))}
      </div>
    </section>
  )
}

function Foot({ report }: { report: AutomationsReport }) {
  const shortDir = report.dir.replace(/^\/(Users|home)\/[^/]+/, '~')
  return (
    <div className="sky-auto-foot">
      <span>During quiet hours (22:00–04:00) sky may sleep — anything due then runs when it wakes.</span>
      <span>Automations are editable files in {shortDir}; managed project charters live in Sky’s data state.</span>
    </div>
  )
}

export function AutomationsMain({
  back,
  onOpen,
  onNew,
  onResumeDraft,
}: {
  back: { label: string; onClick: () => void }
  onOpen: (name: string) => void
  onNew: () => void
  onResumeDraft?: (id: string) => void
}) {
  const { report, refresh } = useAutomations()
  const { drafts, discardDraft } = useAutomationDrafts()
  const [discardTarget, setDiscardTarget] = useState<AutomationDraftSummary | null>(null)
  const [discarding, setDiscarding] = useState(false)
  const [discardError, setDiscardError] = useState<string | null>(null)
  const rows = report?.rows ?? []
  const on = rows.filter((row) => row.state === 'active').length
  const rest = rows.length - on
  const newDrafts = drafts.filter((draft) => !draft.revise)

  useEffect(() => {
    document.title = 'sky · Automations'
  }, [])

  const confirmDiscard = async () => {
    if (!discardTarget || discarding) return
    setDiscarding(true)
    setDiscardError(null)
    try {
      await discardDraft(discardTarget)
      setDiscardTarget(null)
    } catch (err) {
      setDiscardError(err instanceof Error ? err.message : 'Could not discard this draft.')
    } finally {
      setDiscarding(false)
    }
  }

  return (
    <div className="sky-main">
      <header className="sky-head">
        <a
          href="/"
          className="sky-button sky-auto-head-back"
          data-variant="secondary"
          onClick={(event) => inPlace(event, back.onClick)}
        >
          ‹ {back.label}
        </a>
        <span className="sky-title">Automations</span>
        <span className="sky-spacer" style={{ flex: 1 }} />
        <a
          href={newAutomationHref()}
          className="sky-button sky-auto-new-link"
          data-variant="primary"
          onClick={(event) => inPlace(event, onNew)}
        >
          New automation
        </a>
      </header>

      <Modal
        opened={discardTarget !== null}
        centered
        title={discardTarget ? `Discard “${discardTarget.title}”?` : 'Discard draft?'}
        onClose={() => !discarding && setDiscardTarget(null)}
      >
        <p style={{ marginTop: 0 }}>This moves the unfinished draft to Trash. Running automations stay untouched.</p>
        {discardError && (
          <p className="sky-auto-problem" role="alert">
            {discardError}
          </p>
        )}
        <div className="sky-dialog-actions">
          <Button onClick={() => setDiscardTarget(null)} disabled={discarding}>
            Keep draft
          </Button>
          <Button variant="danger" loading={discarding} onClick={() => void confirmDiscard()}>
            Discard
          </Button>
        </div>
      </Modal>

      <div className="sky-scroll">
        <div className="sky-col sky-automations">
          {newDrafts.length > 0 && (
            <section className="sky-block">
              <div className="sky-block-head">
                In Progress
                <span className="sky-spacer" />
                <span className="sky-count">
                  {newDrafts.length} {newDrafts.length === 1 ? 'draft' : 'drafts'} · inactive
                </span>
              </div>
              <div className="sky-block-pad">
                {newDrafts.map((draft) => {
                  const href = newAutomationHref(draft.id)
                  const subtitle = draft.pendingWork
                    ? draft.pendingWork.label
                    : draft.gapCount > 0
                      ? `${draft.gapCount} unmet ${draft.gapCount === 1 ? 'requirement' : 'requirements'} · v${draft.revision}`
                      : draft.trigger
                        ? `${draft.trigger} · v${draft.revision}`
                        : `Draft v${draft.revision} · inactive`
                  return (
                    <div key={draft.id} className="sky-auto-row">
                      <span className="sky-run-dot">
                        <span className="sky-dot" data-tone="live" />
                      </span>
                      <a
                        href={href}
                        className="sky-auto-txt sky-auto-row-link"
                        onClick={(event) => inPlace(event, () => onResumeDraft?.(draft.id))}
                      >
                        <span className="sky-auto-name">{draft.title}</span>
                        <span className="sky-auto-sub">{subtitle}</span>
                      </a>
                      <div className="sky-auto-detail-actions">
                        <a
                          href={href}
                          className="sky-showlink"
                          onClick={(event) => inPlace(event, () => onResumeDraft?.(draft.id))}
                        >
                          Resume
                        </a>
                        <Button
                          size="sm"
                          variant="danger-quiet"
                          aria-label={`Discard draft “${draft.title}”`}
                          onClick={() => {
                            setDiscardError(null)
                            setDiscardTarget(draft)
                          }}
                        >
                          Discard…
                        </Button>
                      </div>
                    </div>
                  )
                })}
              </div>
            </section>
          )}

          <section className="sky-block">
            <div className="sky-block-head">
              Running for You
              <span className="sky-spacer" />
              {rows.length > 0 && (
                <span className="sky-count">
                  {on} on{rest > 0 ? ` · ${rest} off` : ''}
                </span>
              )}
            </div>
            <div className="sky-block-pad">
              {report === null ? (
                <div className="sky-auto-empty">…</div>
              ) : rows.length === 0 ? (
                <div className="sky-auto-empty">
                  Nothing declared yet. Describe a routine to start — charters live in{' '}
                  {report.dir.replace(/^\/(Users|home)\/[^/]+/, '~')}.
                </div>
              ) : (
                rows.map((row) => (
                  <Fragment key={row.name}>
                    <Row row={row} onOpen={onOpen} refresh={refresh} />
                  </Fragment>
                ))
              )}
            </div>
          </section>

          {report && <CharterErrors report={report} />}

          {report?.stateError && (
            <div className="sky-condensed" data-tone="failed">
              — run-state unusable, so every charter reads as never run: {report.stateError} —
            </div>
          )}

          {report && <Foot report={report} />}
        </div>
      </div>
    </div>
  )
}

// -----------------------------------------------------------------------------
// New automation — exported wrapper for callers & main.tsx
// -----------------------------------------------------------------------------

export function NewAutomation({
  draftId = null,
  initialRequest = '',
  navigate,
  onOpenAgent,
  onOpenChat,
}: {
  draftId?: string | null
  initialRequest?: string
  navigate: (to: string, replace?: boolean) => void
  onOpenAgent: (request: string) => void
  onOpenChat?: (request: string) => void
}) {
  return (
    <NewAutomationFlow
      draftId={draftId}
      initialRequest={initialRequest}
      navigate={navigate}
      onOpenAgent={onOpenAgent}
      onOpenChat={onOpenChat}
      scheduleLabel={scheduleWords}
      titleOf={titleOf}
    />
  )
}

// -----------------------------------------------------------------------------
// One automation
// -----------------------------------------------------------------------------

const RUNS_FOLDED = 10

/** The composer idiom: one line that grows, Enter asks, Shift+Enter breaks. */
function AskInput({ placeholder, busy, onAsk }: { placeholder: string; busy: boolean; onAsk: (text: string) => void }) {
  const ref = useRef<HTMLTextAreaElement>(null)
  const submit = () => {
    const text = ref.current?.value.trim()
    if (text && !busy) {
      onAsk(text)
      if (ref.current) ref.current.value = ''
    }
  }
  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault()
      submit()
    }
  }
  return (
    <div className="sky-auto-ask">
      <div className="sky-input">
        <Textarea
          ref={ref}
          variant="unstyled"
          classNames={{ root: 'sky-input-root', input: 'sky-input-field' }}
          autosize
          minRows={1}
          maxRows={6}
          placeholder={placeholder}
          aria-label={placeholder}
          onKeyDown={onKeyDown}
          disabled={busy}
        />
      </div>
      <ActionIcon variant="primary" aria-label="Ask sky" onClick={submit} disabled={busy}>
        ↑
      </ActionIcon>
    </div>
  )
}

function ProposalCard({
  earlier,
  draft,
  accept,
  busy,
  trying,
  error,
  trialResult,
  trialError,
  onAccept,
  onTry,
  onClearTrial,
  onDiscard,
  onCustomize,
}: {
  earlier: DraftWire[]
  draft: DraftWire
  accept: string
  busy: boolean
  trying?: boolean
  error: string | null
  trialResult?: AutomationTrialResult | null
  trialError?: string | null
  onAccept: () => void
  onTry?: () => void
  onClearTrial?: () => void
  onDiscard?: () => void
  onCustomize?: () => void
}) {
  const [fileOpen, setFileOpen] = useState(false)
  const briefHtml = useMemo(() => renderMarkdown(draft.brief), [draft.brief])
  return (
    <ObjectHistory
      kind="automation"
      id="proposal"
      summary="Earlier previews"
      snapshots={earlier.map((version) => (
        <div>
          <strong>{titleOf(version.name)}</strong> · {scheduleWords(version.trigger, version.frame)}
          <pre className="sky-auto-file">{version.contents.trimEnd()}</pre>
        </div>
      ))}
    >
      <section className="sky-block">
        <div className="sky-block-head">
          {titleOf(draft.name)}
          <span className="sky-spacer" />
          <span className="sky-mini">→ automations/{draft.name}.md</span>
        </div>
        <div className="sky-block-pad">
          <div className="sky-auto-spec">
            <span className="sky-auto-spec-key">When</span>
            <span>{scheduleWords(draft.trigger, draft.frame)}</span>
          </div>
          <div className="sky-auto-spec">
            <span className="sky-auto-spec-key">Runs</span>
            <ol className="sky-auto-command-list">
              {(draft.commands ?? [{ run: draft.run, args: draft.args ?? {} }]).map((command, index) => (
                <li key={`${index}-${command.run}`}>
                  <span>{command.run}</span>
                  {draft.commands && draft.commands.length > 1 && command.args.day !== undefined && (
                    <small>{command.args.day === 'yesterday' ? 'Previous day' : String(command.args.day)}</small>
                  )}
                </li>
              ))}
            </ol>
          </div>
          {draft.args?.day !== undefined && (
            <div className="sky-auto-spec">
              <span className="sky-auto-spec-key">Day</span>
              <span>
                {draft.args.day === 'yesterday' ? 'Previous day, worked out at each run' : String(draft.args.day)}
              </span>
            </div>
          )}
          {draft.until && (
            <div className="sky-auto-spec">
              <span className="sky-auto-spec-key">Until</span>
              <span>{draft.until}</span>
            </div>
          )}
          <div className="sky-auto-spec" data-last="true">
            <span className="sky-auto-spec-key">Why</span>
            {briefHtml ? (
              <RenderedHtml className="sky-body sky-rendered sky-auto-brief" html={briefHtml} />
            ) : (
              <span style={{ whiteSpace: 'pre-wrap' }}>{draft.brief}</span>
            )}
          </div>

          <button type="button" className="sky-showlink" onClick={() => setFileOpen((open) => !open)}>
            {fileOpen ? '▾' : '▸'} The whole file
          </button>
          {fileOpen && <pre className="sky-auto-file">{draft.contents.trimEnd()}</pre>}

          {error && (
            <div className="sky-auto-problem" role="alert">
              {error}
            </div>
          )}
          {(trialResult || trialError) && (
            <div style={{ marginTop: 12 }}>
              <AutomationTrialPanel result={trialResult ?? null} error={trialError ?? null} onDismiss={onClearTrial} />
            </div>
          )}
          <div className="sky-auto-actions">
            <Button variant="primary" onClick={onAccept} disabled={busy}>
              {busy && !trying ? 'Writing…' : accept}
            </Button>
            {onTry && (
              <Button onClick={onTry} disabled={busy} loading={trying}>
                {trying ? 'Trying…' : 'Try it'}
              </Button>
            )}
            {onCustomize && (
              <Button onClick={onCustomize} disabled={busy}>
                Customize
              </Button>
            )}
            {onDiscard && (
              <Button onClick={onDiscard} disabled={busy}>
                Discard
              </Button>
            )}
          </div>
        </div>
      </section>
    </ObjectHistory>
  )
}

/** Direct settings and written requests both produce durable revision drafts before saving. */
function ChangeIt({
  name,
  existingDraftId,
  onSaved,
}: {
  name: string
  existingDraftId: string | null
  onSaved: (note: string) => void
}) {
  const [mode, setMode] = useState('commands')
  const [initialSetup, setInitialSetup] = useState<AutomationSetup>()
  const wasLoadingRef = useRef(false)
  const resetRef = useRef<() => void>(() => {})
  const flow = useAutomationDraft({
    draftId: existingDraftId,
    revise: name,
    onApproved: () => {
      setInitialSetup(undefined)
      resetRef.current()
      onSaved('updated — file rewritten')
    },
    onDiscarded: () => {
      setInitialSetup(undefined)
      resetRef.current()
      onSaved('unfinished edit discarded — running routine unchanged')
    },
  })
  resetRef.current = flow.reset
  const { data, revision, loading, thinking, trying, busy, error, approveError, trialResult, trialError } = flow

  useEffect(() => {
    if (wasLoadingRef.current && !loading && data.setup) {
      setInitialSetup(data.setup)
    }
    wasLoadingRef.current = loading
  }, [loading, data.setup])

  const preview = (setup: AutomationSetup) => {
    void flow.previewSetup(setup)
  }

  const ask = (request: string) => {
    void flow.submitTurn({ text: request })
  }

  const proposal = data.proposal
  const earlier = proposal ? data.proposals.slice(0, -1) : data.proposals

  return (
    <section className="sky-block">
      <div className="sky-block-head">
        Edit automation
        <span className="sky-spacer" />
        {revision > 0 && <span className="sky-count">Unfinished draft v{revision} · running routine untouched</span>}
      </div>
      <div className="sky-block-pad">
        <SegmentedControl
          aria-label="Edit automation"
          fullWidth
          classNames={{ label: 'sky-auto-mode-label' }}
          value={mode}
          disabled={busy}
          data={[
            { value: 'commands', label: 'Commands & Conditions' },
            { value: 'describe', label: 'Describe a Change' },
          ]}
          onChange={(value) => {
            setMode(value)
          }}
        />
        <div style={{ marginTop: 20 }}>
          <div hidden={mode !== 'commands'}>
            <Fragment key={name}>
              <AutomationBuilder
                revise={name}
                initialSetup={initialSetup}
                busy={busy}
                onPreview={preview}
                onChange={() => {
                  if (data.proposal) flow.update({ proposal: undefined })
                }}
              />
            </Fragment>
          </div>
          <div hidden={mode !== 'describe'}>
            <AskInput
              placeholder="Tell sky what to change — “run at 8 instead”, “skip fridays”…"
              busy={busy}
              onAsk={ask}
            />
          </div>
        </div>
        {thinking && (
          <div className="sky-condensed" style={{ marginTop: 10 }}>
            — sky is preparing the revision… —
          </div>
        )}
        {data.gaps.length > 0 && !thinking && (
          <div className="sky-auto-notice" data-tone="warn" style={{ marginTop: 14 }} role="status">
            <strong>What is missing before this change can apply</strong>
            <ul className="sky-auto-notice-list">
              {data.gaps.map((gap, index) => (
                <li key={`${gap.kind}-${index}`}>
                  <strong>{gap.summary}:</strong> {gap.detail}
                </li>
              ))}
            </ul>
          </div>
        )}
        {error && !proposal && (
          <div className="sky-condensed" data-tone="failed" style={{ marginTop: 10 }}>
            — {error} —
          </div>
        )}
        {proposal && (
          <div style={{ marginTop: 14 }}>
            <ProposalCard
              earlier={earlier}
              draft={proposal}
              accept="Apply"
              busy={busy}
              trying={trying}
              error={approveError ?? error}
              trialResult={trialResult}
              trialError={trialError}
              onAccept={() => void flow.approve()}
              onTry={() => void flow.runTrial()}
              onClearTrial={flow.clearTrial}
              onDiscard={() => void flow.discard()}
              onCustomize={
                mode === 'describe'
                  ? () => {
                      if (data.setup) setInitialSetup(data.setup)
                      setMode('commands')
                    }
                  : undefined
              }
            />
          </div>
        )}
      </div>
    </section>
  )
}

function RunLine({ run }: { run: AutomationLastRun }) {
  const late = run.lateMinutes && run.lateMinutes > 0 ? ` · +${run.lateMinutes}m` : ''
  return (
    <div className="sky-auto-runline" data-tone={run.outcome}>
      <span className="sky-auto-at">{whenWords(run.clock)}</span>
      <span className="sky-auto-runtxt">
        <span className="sky-auto-outcome">{outcomeWords(run)}</span>
        {run.message ? ` — ${run.message}` : ''}
        {late}
      </span>
    </div>
  )
}

export function AutomationDetail({ name, back }: { name: string; back: { label: string; onClick: () => void } }) {
  const editRef = useRef<HTMLDivElement>(null)
  const { report, refresh } = useAutomations()
  const { drafts } = useAutomationDrafts()
  const row = report?.rows.find((candidate) => candidate.name === name) ?? null
  const existingEditDraft = drafts.find((candidate) => candidate.revise === name) ?? null
  const [allRuns, setAllRuns] = useState(false)
  const [running, setRunning] = useState(false)
  const [trying, setTrying] = useState(false)
  const [trialResult, setTrialResult] = useState<AutomationTrialResult | null>(null)
  const [trialError, setTrialError] = useState<string | null>(null)
  const [note, setNote] = useState<string | null>(null)
  const briefHtml = useMemo(() => (row?.brief ? renderMarkdown(row.brief) : null), [row?.brief])

  useEffect(() => {
    document.title = `sky · ${titleOf(name)}`
    setTrialResult(null)
    setTrialError(null)
  }, [name])

  // The outcome note stands long enough to read, then steps aside.
  useEffect(() => {
    if (!note) return
    const timer = setTimeout(() => setNote(null), 8_000)
    return () => clearTimeout(timer)
  }, [note])

  const runNow = () => {
    setRunning(true)
    setNote(null)
    void postRun(name)
      .then((outcome) => {
        if (!outcome) setNote("couldn't reach sky")
        else if (outcome.outcome === 'failed') setNote(`couldn't run${outcome.message ? ` — ${outcome.message}` : ''}`)
        else if (outcome.outcome === 'nothing') setNote('ran — nothing to do')
        else setNote(`ran${outcome.message ? ` — ${outcome.message}` : ''}`)
        refresh()
      })
      .finally(() => setRunning(false))
  }

  const runTrial = () => {
    setTrying(true)
    setTrialError(null)
    void automationRequest<AutomationTrialResult>(`automation/${encodeURIComponent(name)}/trial`, {})
      .then((result) => setTrialResult(result))
      .catch((err: unknown) => {
        setTrialResult(null)
        setTrialError(err instanceof Error ? err.message : 'Could not run a safe trial for this automation.')
      })
      .finally(() => setTrying(false))
  }

  const runs = row?.runs ?? []
  const shown = allRuns ? runs : runs.slice(0, RUNS_FOLDED)

  return (
    <div className="sky-main">
      <header className="sky-head sky-auto-detail-head">
        <a
          href={automationsHref()}
          className="sky-button sky-auto-head-back sky-auto-back"
          data-variant="secondary"
          onClick={(event) => inPlace(event, back.onClick)}
        >
          ‹ {back.label}
        </a>
        <span className="sky-title">{titleOf(name)}</span>
        <span className="sky-spacer" style={{ flex: 1 }} />
        {row && (
          <div className="sky-auto-detail-actions">
            <Button
              variant="primary"
              size="sm"
              onClick={() => {
                editRef.current?.scrollIntoView({ block: 'start' })
                const input = editRef.current?.querySelector<HTMLInputElement>('input[role="combobox"]')
                input?.focus({ preventScroll: true })
                input?.select()
              }}
            >
              Edit automation
            </Button>
            <Button size="sm" onClick={runTrial} disabled={trying || running} loading={trying}>
              {trying ? 'Trying…' : 'Try it'}
            </Button>
            <Button size="sm" onClick={runNow} disabled={running || trying}>
              {running ? 'Running…' : 'Run now'}
            </Button>
            <StatusSwitch row={row} refresh={refresh} />
          </div>
        )}
      </header>

      <div className="sky-scroll">
        <div className="sky-col sky-automations">
          {report && !row && (
            <div className="sky-auto-empty">
              There is no automation named “{name}”. The overview lists what's declared.
            </div>
          )}

          {row && (
            <>
              {note && (
                <div className="sky-auto-run-note" role="status">
                  {note}
                </div>
              )}
              {(trialResult || trialError) && (
                <AutomationTrialPanel
                  result={trialResult}
                  error={trialError}
                  onDismiss={() => {
                    setTrialResult(null)
                    setTrialError(null)
                  }}
                />
              )}
              <section className="sky-block">
                <div className="sky-block-head">
                  What it does
                  <span className="sky-spacer" />
                  <span className="sky-count">
                    {row.commands && row.commands.length > 1 ? `${row.commands.length} commands` : `runs ${row.run}`}
                  </span>
                </div>
                <div className="sky-block-pad">
                  {row.brief ? (
                    briefHtml ? (
                      <RenderedHtml className="sky-body sky-rendered sky-auto-brief" html={briefHtml} />
                    ) : (
                      <p className="sky-auto-briefraw">{row.brief}</p>
                    )
                  ) : (
                    <div className="sky-auto-empty">The charter has no brief — the file is frontmatter only.</div>
                  )}
                </div>
              </section>

              <section className="sky-block">
                <div className="sky-block-head">When</div>
                <div className="sky-block-pad">
                  <div className="sky-auto-schedule">{scheduleWords(row.trigger, row.frame)}</div>
                  {row.due && <div className="sky-auto-due">due — runs within a minute</div>}
                  {row.unknownKeys.length > 0 && (
                    <div className="sky-auto-sub sky-auto-warn" style={{ marginTop: 6 }}>
                      nothing reads: {row.unknownKeys.join(', ')} — probably a typo in the file
                    </div>
                  )}
                </div>
              </section>

              <div ref={editRef} className="sky-auto-edit">
                <Fragment key={name}>
                  <ChangeIt
                    name={name}
                    existingDraftId={existingEditDraft?.id ?? null}
                    onSaved={(saved) => {
                      setNote(saved)
                      refresh()
                    }}
                  />
                </Fragment>
              </div>

              <div>
                <p className="sky-rec-label">Runs</p>
                {runs.length === 0 ? (
                  <div className="sky-auto-empty">No runs recorded yet.</div>
                ) : (
                  <>
                    {shown.map((run, index) => (
                      <Fragment key={`${run.utc}-${index}`}>
                        <RunLine run={run} />
                      </Fragment>
                    ))}
                    {runs.length > RUNS_FOLDED && !allRuns && (
                      <button type="button" className="sky-showlink" onClick={() => setAllRuns(true)}>
                        Show all {runs.length}
                      </button>
                    )}
                  </>
                )}
              </div>

              <div className="sky-auto-foot">
                <span>
                  a file: {row.managed ? 'state/' : ''}automations/{row.file} ·{' '}
                  <a
                    href={
                      row.managed
                        ? `/automations/_api/automation/${encodeURIComponent(row.name)}/file`
                        : fileHref(`automations/${row.file}`)
                    }
                  >
                    View file
                  </a>{' '}
                  — edit it by hand any time; this page reads whatever the file says
                </span>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  )
}

/** The sidebar's automation rows — the overview's roster and active drafts, rendered as real links. */
export function AutomationsSideNav({
  activeName,
  activeDraftId,
  onOverview,
  onOpen,
  onOpenDraft,
  overviewActive,
}: {
  activeName: string | null
  activeDraftId?: string | null
  onOverview: () => void
  onOpen: (name: string) => void
  onOpenDraft?: (id: string) => void
  overviewActive: boolean
}) {
  const { report } = useAutomations()
  const { drafts } = useAutomationDrafts()
  const newDrafts = drafts.filter((draft) => !draft.revise)

  return (
    <>
      <a
        href={automationsHref()}
        className="sky-thread"
        data-active={overviewActive}
        aria-current={overviewActive ? 'page' : undefined}
        onClick={(event) => inPlace(event, onOverview)}
      >
        <span>Overview</span>
      </a>
      {(report?.rows ?? []).map((row) => {
        const active = row.name === activeName
        return (
          <a
            key={row.name}
            href={automationDetailHref(row.name)}
            className="sky-thread"
            data-active={active}
            aria-current={active ? 'page' : undefined}
            onClick={(event) => inPlace(event, () => onOpen(row.name))}
          >
            <span>{titleOf(row.name)}</span>
            <span className="sky-meta">{sidebarMeta(row)}</span>
          </a>
        )
      })}
      {newDrafts.length > 0 && (
        <>
          <div className="sky-side-label">In Progress</div>
          {newDrafts.map((draft) => {
            const active = draft.id === activeDraftId
            return (
              <a
                key={draft.id}
                href={newAutomationHref(draft.id)}
                className="sky-thread"
                data-active={active}
                aria-current={active ? 'page' : undefined}
                onClick={(event) => inPlace(event, () => onOpenDraft?.(draft.id))}
              >
                <span>{draft.title}</span>
                <span className="sky-meta">v{draft.revision}</span>
              </a>
            )
          })}
        </>
      )}
    </>
  )
}

export { automationRequest }
