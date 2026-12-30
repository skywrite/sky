import { Button, Checkbox, Select, Textarea } from '@mantine/core'
import { useState } from 'react'
import type { VoiceLesson, VoiceRules } from '#lib/writingVoice/types.ts'
import type { ToolAssignment } from '#universal/ai/toolAssignments.ts'
import { MarkdownField } from '../editor/markdownEditor.tsx'
import { toolHref } from '../settings/models/routes.ts'
import { Block, codePill, Row } from '../settings/settingsBlocks.tsx'
import { inPlace } from '../shell/inPlace.ts'
import { writingStyleHref } from './routes.ts'
import { writingVoiceRequest } from './voiceApi.ts'
import type { VoiceStatus } from './writingVoice.tsx'

const FOLLOW_CHAT_MODEL = '__parent__'
const ROLE_PREFIX = '__role__:'

type SeedProposal = VoiceLesson & { id: string; checked: boolean }

type SeedResponse = {
  rules: VoiceLesson[]
  sampleCount: number
  sources: string[]
}

const normalizeRules = (text: string) => text.replace(/\n+$/, '')

/** Split a pasted multi-message block into individual samples (supports `---` dividers or paragraph breaks). */
function parsePastedSamples(input: string): Array<{ medium: string; text: string }> {
  const trimmed = input.trim()
  if (!trimmed) return []
  const byDivider = trimmed
    .split(/\n\s*-{3,}\s*\n/)
    .map((part) => part.trim())
    .filter((part) => part.length >= 10)
  if (byDivider.length > 1) return byDivider.slice(0, 10).map((text) => ({ medium: 'Message', text }))
  return [{ medium: 'Message', text: trimmed }]
}

function appendStarterRules(current: string, additions: readonly VoiceLesson[]): string {
  const bullets = additions.map((rule) => `- **${rule.scope}:** ${rule.text}`).join('\n')
  const base = normalizeRules(current)
  return base ? `${base}\n\n${bullets}\n` : `# Writing rules\n\n${bullets}\n`
}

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

function CheckIcon() {
  return (
    <svg
      width="15"
      height="15"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.1"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="m5 12 4 4L19 6" />
    </svg>
  )
}

export function StyleGuideTab({
  status,
  rules,
  rulesRevision,
  editorKey,
  rawMarkdown,
  pendingCount,
  model,
  chatModel,
  navigate,
  onRulesChange,
  onToggleRaw,
  onReloadRules,
  onRulesSaved,
  onModelChange,
  onChatModelChange,
}: {
  status: VoiceStatus | null
  rules: string
  rulesRevision: string
  editorKey: number
  rawMarkdown: boolean
  pendingCount: number
  model: { profile: string; choices: Array<{ value: string; label: string }> }
  chatModel?: ToolAssignment
  navigate?: (path: string, replace?: boolean) => void
  onRulesChange: (next: string) => void
  onToggleRaw: () => void
  onReloadRules: () => void
  onRulesSaved: (saved: VoiceRules) => Promise<void>
  onModelChange: (profile: string) => void
  onChatModelChange?: (assignment: ToolAssignment) => Promise<void>
}) {
  const [saving, setSaving] = useState(false)
  const [modelBusy, setModelBusy] = useState(false)
  const [error, setError] = useState('')
  const [note, setNote] = useState('')

  // Cold-start onboarding state (shown while on default starter rules)
  const [seedMode, setSeedMode] = useState<'idle' | 'paste' | 'scanning'>('idle')
  const [pasteText, setPasteText] = useState('')
  const [seedBusy, setSeedBusy] = useState(false)
  const [seedError, setSeedError] = useState('')
  const [seedProposals, setSeedProposals] = useState<SeedProposal[] | null>(null)
  const [seedSummary, setSeedSummary] = useState('')

  const dirty = Boolean(status && normalizeRules(rules) !== normalizeRules(status.rules.text))
  const hasConflict = Boolean(status && rulesRevision && status.rules.revision !== rulesRevision)
  const learningHref = writingStyleHref('learning')
  const connectionsHref = '/settings/connections'

  const go = (href: string) => (event: React.MouseEvent<HTMLAnchorElement>) => {
    if (navigate) inPlace(event, () => navigate(href))
  }

  const saveRules = async (nextText: string, message: string) => {
    if (!status || saving) return
    setSaving(true)
    setError('')
    setNote('')
    try {
      const saved = await writingVoiceRequest<VoiceRules>('/rules', 'PUT', {
        text: nextText,
        revision: rulesRevision,
      })
      await onRulesSaved(saved)
      setNote(message)
    } catch (problem) {
      setError(problem instanceof Error ? problem.message : 'Style Guide could not be saved.')
    } finally {
      setSaving(false)
    }
  }

  const runSeed = async (payload: { fromSent?: boolean; samples?: Array<{ medium: string; text: string }> }) => {
    if (seedBusy) return
    setSeedBusy(true)
    setSeedError('')
    setSeedProposals(null)
    if (payload.fromSent) setSeedMode('scanning')
    try {
      const result = await writingVoiceRequest<SeedResponse>('/seed', 'POST', payload)
      if (!result.rules.length) {
        setSeedError('No distinct style rules stood out from those samples yet. Try pasting a few longer messages.')
        setSeedMode(payload.fromSent ? 'idle' : 'paste')
        return
      }
      setSeedProposals(result.rules.map((rule, index) => ({ ...rule, id: `seed-${index}`, checked: true })))
      setSeedSummary(
        result.sources.length
          ? `Suggested from ${result.sampleCount} recent sent ${result.sampleCount === 1 ? 'message' : 'messages'} (${result.sources.join(', ')})`
          : `Suggested from ${result.sampleCount} writing ${result.sampleCount === 1 ? 'sample' : 'samples'}`,
      )
      setSeedMode('idle')
    } catch (problem) {
      setSeedError(problem instanceof Error ? problem.message : 'Sky could not analyze your writing samples.')
      setSeedMode(payload.fromSent ? 'idle' : 'paste')
    } finally {
      setSeedBusy(false)
    }
  }

  const applySeed = async () => {
    if (!seedProposals) return
    const selected = seedProposals.filter((item) => item.checked)
    if (!selected.length) return
    const merged = appendStarterRules(rules, selected)
    await saveRules(
      merged,
      `Added ${selected.length} starter ${selected.length === 1 ? 'rule' : 'rules'} to your Style Guide.`,
    )
    setSeedProposals(null)
    setPasteText('')
    setSeedMode('idle')
  }

  // Build In Chat select value and options cleanly across parent / preset / role tool assignments.
  const chatSelectValue =
    !chatModel || chatModel.kind === 'parent'
      ? FOLLOW_CHAT_MODEL
      : chatModel.kind === 'role'
        ? `${ROLE_PREFIX}${chatModel.value}`
        : chatModel.value

  const chatSelectOptions = [
    { value: FOLLOW_CHAT_MODEL, label: 'Follow active chat model' },
    ...(chatModel?.kind === 'role'
      ? [{ value: `${ROLE_PREFIX}${chatModel.value}`, label: `Role: ${chatModel.value}` }]
      : []),
    ...(chatModel?.kind === 'preset' && !model.choices.some((choice) => choice.value === chatModel.value)
      ? [{ value: chatModel.value, label: `Unavailable configuration: ${chatModel.value}`, disabled: true }]
      : []),
    ...model.choices,
  ]

  const backgroundSelectOptions = model.choices.some((choice) => choice.value === model.profile)
    ? model.choices
    : [{ value: model.profile, label: `Unavailable configuration: ${model.profile}`, disabled: true }, ...model.choices]

  const changeChatModel = async (value: string | null) => {
    if (!value || !onChatModelChange || modelBusy) return
    const assignment: ToolAssignment =
      value === FOLLOW_CHAT_MODEL
        ? { kind: 'parent' }
        : value.startsWith(ROLE_PREFIX)
          ? {
              kind: 'role',
              value: value.slice(ROLE_PREFIX.length) as Extract<ToolAssignment, { kind: 'role' }>['value'],
            }
          : { kind: 'preset', value }
    setModelBusy(true)
    setError('')
    setNote('')
    try {
      await onChatModelChange(assignment)
      setNote('In-chat model updated.')
    } catch (problem) {
      setError(problem instanceof Error ? problem.message : 'Sky could not update the in-chat model.')
    } finally {
      setModelBusy(false)
    }
  }

  return (
    <div className="sky-writing-stack">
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

      {status?.isDefaultRules && (
        <section className="sky-writing-cold" aria-label="Start from your real writing">
          <div className="sky-writing-cold-head">
            <div>
              <h2 className="sky-writing-cold-title">Start from your real writing</h2>
              <p className="sky-writing-cold-sub">
                You’re on the default guide. Seed Ghostwriter from a few messages you like — you approve every rule.
              </p>
            </div>
            <div className="sky-writing-cold-actions">
              <Button
                size="compact-sm"
                loading={seedBusy && seedMode === 'scanning'}
                disabled={seedBusy || saving}
                onClick={() => void runSeed({ fromSent: true })}
              >
                Import from sent messages
              </Button>
              <Button
                size="compact-sm"
                variant="primary-quiet"
                disabled={seedBusy || saving}
                onClick={() => {
                  setSeedError('')
                  setSeedProposals(null)
                  setSeedMode((current) => (current === 'paste' ? 'idle' : 'paste'))
                }}
              >
                Paste samples
              </Button>
            </div>
          </div>

          {seedError && (
            <div role="alert" className="sky-writing-cold-error">
              <p className="sky-writing-error">{seedError}</p>
              {seedError.includes('Connections') && (
                <a href={connectionsHref} onClick={go(connectionsHref)} className="sky-writing-inline-link">
                  Open Connections →
                </a>
              )}
            </div>
          )}

          {seedMode === 'paste' && !seedProposals && (
            <div className="sky-writing-cold-paste">
              <Textarea
                label="Paste 2–3 messages you’ve written"
                description="Separate multiple messages with --- on its own line."
                placeholder="Paste a few emails or Slack messages that sound like you…"
                value={pasteText}
                onChange={(event) => setPasteText(event.currentTarget.value)}
                autosize
                minRows={4}
                maxRows={12}
                maxLength={40_000}
                disabled={seedBusy}
              />
              <div className="sky-writing-inline-actions">
                <Button
                  size="compact-sm"
                  disabled={seedBusy}
                  onClick={() => {
                    setSeedMode('idle')
                    setSeedError('')
                  }}
                >
                  Cancel
                </Button>
                <Button
                  size="compact-sm"
                  variant="primary"
                  loading={seedBusy}
                  disabled={seedBusy || parsePastedSamples(pasteText).length === 0}
                  onClick={() => void runSeed({ samples: parsePastedSamples(pasteText) })}
                >
                  Suggest rules
                </Button>
              </div>
            </div>
          )}

          {seedProposals && (
            <div className="sky-writing-cold-extract">
              <div className="sky-writing-cold-extract-head">
                <CheckIcon />
                <span>
                  {seedProposals.length} starter {seedProposals.length === 1 ? 'rule' : 'rules'} suggested
                </span>
                {seedSummary && <span className="sky-writing-cold-extract-sub">· {seedSummary}</span>}
              </div>
              <div className="sky-writing-cold-checks">
                {seedProposals.map((item) => (
                  <Checkbox
                    key={item.id}
                    checked={item.checked}
                    disabled={saving}
                    onChange={(event) => {
                      const checked = event.currentTarget.checked
                      setSeedProposals((current) =>
                        current ? current.map((entry) => (entry.id === item.id ? { ...entry, checked } : entry)) : null,
                      )
                    }}
                    label={
                      <span>
                        <strong>{item.scope}:</strong> {item.text}
                      </span>
                    }
                  />
                ))}
              </div>
              <div className="sky-writing-inline-actions">
                <Button size="compact-sm" disabled={saving} onClick={() => setSeedProposals(null)}>
                  Cancel
                </Button>
                <Button
                  size="compact-sm"
                  variant="primary"
                  loading={saving}
                  disabled={saving || !seedProposals.some((item) => item.checked)}
                  onClick={() => void applySeed()}
                >
                  Add to Style Guide
                </Button>
              </div>
            </div>
          )}
        </section>
      )}

      {pendingCount > 0 && (
        <div className="sky-writing-nudge" role="region" aria-label="Pending voice questions">
          <span className="sky-writing-nudge-left">
            <SparkIcon />
            <span>
              Ghostwriter has{' '}
              <strong>
                {pendingCount} {pendingCount === 1 ? 'question' : 'questions'}
              </strong>{' '}
              about recent edits.
            </span>
          </span>
          <a href={learningHref} onClick={go(learningHref)} className="sky-writing-nudge-link">
            Review →
          </a>
        </div>
      )}

      <section className="sky-writing-guide-card" aria-label="Style Guide">
        {!status ? (
          <div className="sky-writing-guide-loading" role="status">
            Loading your Style Guide…
          </div>
        ) : rawMarkdown ? (
          <Textarea
            className="sky-writing-guide-raw"
            aria-label="Your writing rules"
            value={rules}
            onChange={(event) => onRulesChange(event.currentTarget.value)}
            autosize
            minRows={10}
            maxRows={26}
            maxLength={80_000}
            disabled={saving}
          />
        ) : (
          <MarkdownField
            key={editorKey}
            className="sky-writing-guide-editor"
            initial={rules}
            label="Your writing rules"
            disabled={saving}
            onChange={onRulesChange}
          />
        )}
        <div className="sky-writing-guide-footer">
          <span className="sky-writing-guide-status">
            {dirty ? 'Unsaved changes' : <>Saved in {codePill('me/voice/rules.md')}</>}
          </span>
          <div className="sky-writing-guide-footer-actions">
            {hasConflict && (
              <Button size="compact-sm" disabled={saving} onClick={onReloadRules}>
                Load updated rules
              </Button>
            )}
            <Button size="compact-sm" disabled={!status || saving} onClick={onToggleRaw}>
              {rawMarkdown ? 'Rich text' : 'Markdown'}
            </Button>
            <Button
              size="compact-sm"
              variant="primary"
              loading={saving}
              disabled={!status || saving || !dirty}
              onClick={() => void saveRules(rules, 'Style Guide saved.')}
            >
              Save
            </Button>
          </div>
        </div>
      </section>

      <Block head="Model">
        {onChatModelChange && (
          <Row label="In Chat" sub="Used when drafting or revising messages in a conversation.">
            <Select
              aria-label="In Chat model"
              searchable
              allowDeselect={false}
              value={chatSelectValue}
              data={chatSelectOptions}
              onChange={(value) => void changeChatModel(value)}
              disabled={saving || modelBusy}
              nothingFoundMessage="No matching model configurations"
            />
          </Row>
        )}
        <Row
          label="Replies & background learning"
          sub={
            <>
              Used for Today replies, writing practice, and learning from your edits. Manage presets under{' '}
              <a href={toolHref('me_voice')} onClick={go(toolHref('me_voice'))} className="sky-writing-inline-link">
                AI → Models
              </a>
              .
            </>
          }
          last
        >
          <Select
            aria-label="Model configuration"
            searchable
            allowDeselect={false}
            value={model.profile}
            data={backgroundSelectOptions}
            onChange={(value) => value && onModelChange(value)}
            disabled={saving || modelBusy}
            nothingFoundMessage="No matching model configurations"
          />
        </Row>
      </Block>
    </div>
  )
}
