import { Button, Select, Textarea, TextInput } from '@mantine/core'
import { useEffect, useMemo, useState } from 'react'
import type { VoiceDraft, VoiceEditRecord } from '#lib/writingVoice/types.ts'
import { renderStatic } from '../editor/wysiwyg/render.ts'
import { RenderedHtml } from '../lib/renderedHtml.tsx'
import { writingVoiceRequest } from './voiceApi.ts'
import { VoiceEditCard, type DismissedEditKind } from './VoiceEditCard.tsx'

const MEDIUMS = ['Email', 'Slack', 'Text message', 'LinkedIn']

const PRESETS = [
  {
    id: 'reschedule',
    label: 'Reschedule email',
    medium: 'Email',
    recipient: 'Maya Lin',
    meaning: 'Push Thursday Atlas API review to next Tuesday at 2pm so we can finish load tests first.',
  },
  {
    id: 'decline',
    label: 'Polite decline',
    medium: 'Email',
    recipient: 'Sam Rivera',
    meaning: 'Decline speaking on the Q2 panel — calendar is full with the Atlas launch, suggest Maya Lin instead.',
  },
  {
    id: 'slack',
    label: 'Quick Slack update',
    medium: 'Slack',
    recipient: '#atlas-launch',
    meaning: 'Load tests passed at 5k req/s, p99 latency stayed under 42ms, green light for Thursday deploy.',
  },
] as const

type SandboxDraft = {
  text: string
  medium: string
  recipient: string
  meaning: string
}

function EditIcon() {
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
      <path d="m15 5 4 4 M4 20l4.5-1L21 6.5a1.5 1.5 0 0 0 0-2L19.5 3a1.5 1.5 0 0 0-2 0L5 15.5Z" />
    </svg>
  )
}

export function TryGhostwriterTab({ onStatusChange }: { onStatusChange: () => Promise<void> }) {
  const [presetId, setPresetId] = useState<string | null>(null)
  const [medium, setMedium] = useState('Email')
  const [recipient, setRecipient] = useState('')
  const [meaning, setMeaning] = useState('')
  const [drafting, setDrafting] = useState<AbortController | null>(null)
  const [savingEdit, setSavingEdit] = useState(false)
  const [error, setError] = useState('')
  const [note, setNote] = useState('')

  const [draft, setDraft] = useState<SandboxDraft | null>(null)
  const [editing, setEditing] = useState(false)
  const [revised, setRevised] = useState('')
  const [copied, setCopied] = useState(false)
  const [activeEdit, setActiveEdit] = useState<VoiceEditRecord | null>(null)
  const [dismissedKind, setDismissedKind] = useState<DismissedEditKind | undefined>(undefined)

  useEffect(() => () => drafting?.abort(), [drafting])
  useEffect(() => {
    if (!copied) return
    const timer = setTimeout(() => setCopied(false), 1800)
    return () => clearTimeout(timer)
  }, [copied])

  const draftHtml = useMemo(() => (draft ? renderStatic(draft.text) : ''), [draft?.text])

  const applyPreset = (preset: (typeof PRESETS)[number]) => {
    setPresetId(preset.id)
    setMedium(preset.medium)
    setRecipient(preset.recipient)
    setMeaning(preset.meaning)
    setDraft(null)
    setEditing(false)
    setRevised('')
    setActiveEdit(null)
    setDismissedKind(undefined)
    setError('')
    setNote('')
  }

  const runDraft = async () => {
    if (drafting || savingEdit || !meaning.trim() || !medium.trim()) return
    const stop = new AbortController()
    setDrafting(stop)
    setError('')
    setNote('')
    try {
      const result = await writingVoiceRequest<VoiceDraft>(
        '/draft',
        'POST',
        { meaning, medium, recipient },
        stop.signal,
      )
      setDraft({ text: result.draft, medium, recipient: recipient.trim(), meaning })
      setEditing(false)
      setRevised(result.draft)
      setActiveEdit(null)
      setDismissedKind(undefined)
    } catch (problem) {
      if (stop.signal.aborted) {
        setNote('Draft canceled.')
      } else {
        setError(problem instanceof Error ? problem.message : 'Ghostwriter could not draft right now.')
      }
    } finally {
      setDrafting(null)
    }
  }

  const saveEdit = async () => {
    if (!draft || savingEdit || !revised.trim() || revised === draft.text) return
    setSavingEdit(true)
    setError('')
    setNote('')
    try {
      const result = await writingVoiceRequest<{ edit: VoiceEditRecord | null }>('/edits', 'POST', {
        original: draft.text,
        revised,
        medium: draft.medium,
        recipient: draft.recipient,
        context: draft.meaning.slice(0, 8000),
      })
      setDraft({ ...draft, text: revised })
      setEditing(false)
      setActiveEdit(result.edit)
      setDismissedKind(undefined)
      await onStatusChange()
    } catch (problem) {
      setError(problem instanceof Error ? problem.message : 'Sky could not save your revision.')
    } finally {
      setSavingEdit(false)
    }
  }

  const copyDraft = async () => {
    if (!draft) return
    try {
      await navigator.clipboard.writeText(draft.text)
      setCopied(true)
    } catch {
      setError('Could not copy to clipboard.')
    }
  }

  return (
    <div className="sky-writing-stack">
      <p className="sky-writing-try-lead">
        Test how Ghostwriter sounds with your current Style Guide. Edit the draft directly to teach a new preference —
        nothing is ever sent.
      </p>

      <div className="sky-writing-presets" role="group" aria-label="Quick presets">
        {PRESETS.map((preset) => (
          <button
            key={preset.id}
            type="button"
            className="sky-writing-preset"
            aria-pressed={presetId === preset.id}
            disabled={Boolean(drafting) || savingEdit}
            onClick={() => applyPreset(preset)}
          >
            {preset.label}
          </button>
        ))}
      </div>

      <div className="sky-writing-try-form">
        <div className="sky-writing-try-grid">
          <Select
            label="Medium"
            allowDeselect={false}
            data={MEDIUMS}
            value={medium}
            onChange={(value) => {
              if (value) {
                setMedium(value)
                setPresetId(null)
              }
            }}
            disabled={Boolean(drafting) || savingEdit}
          />
          <TextInput
            label="Recipient (optional)"
            placeholder="e.g. Maya Lin"
            value={recipient}
            maxLength={300}
            onChange={(event) => {
              setRecipient(event.currentTarget.value)
              setPresetId(null)
            }}
            disabled={Boolean(drafting) || savingEdit}
          />
        </div>
        <Textarea
          label="What do you want to say?"
          placeholder="Write the rough idea, key facts, or decision…"
          value={meaning}
          onChange={(event) => {
            setMeaning(event.currentTarget.value)
            setPresetId(null)
          }}
          autosize
          minRows={3}
          maxLength={40_000}
          disabled={Boolean(drafting) || savingEdit}
        />
        <div className="sky-writing-try-actions">
          {drafting ? (
            <Button onClick={() => drafting.abort()}>Stop drafting</Button>
          ) : (
            <Button
              variant="primary"
              disabled={savingEdit || !meaning.trim() || !medium.trim()}
              onClick={() => void runDraft()}
            >
              Draft with Ghostwriter
            </Button>
          )}
        </div>
      </div>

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

      {draft && (
        <section className="sky-writing-try-card" aria-label="Sandbox draft">
          <div className="sky-writing-try-card-head">
            <span>
              <strong>{draft.medium}</strong>
              {draft.recipient ? ` · ${draft.recipient}` : ''}
            </span>
            <span>{activeEdit ? 'v2 · Edited' : 'v1'}</span>
          </div>

          {editing ? (
            <div className="sky-writing-try-editor">
              <Textarea
                autoFocus
                label="Revise the draft"
                value={revised}
                onChange={(event) => setRevised(event.currentTarget.value)}
                autosize
                minRows={4}
                maxLength={40_000}
                disabled={savingEdit}
              />
              <div className="sky-writing-inline-actions">
                <Button
                  size="compact-sm"
                  disabled={savingEdit}
                  onClick={() => {
                    setEditing(false)
                    setRevised(draft.text)
                  }}
                >
                  Cancel
                </Button>
                <Button
                  size="compact-sm"
                  variant="primary"
                  loading={savingEdit}
                  disabled={savingEdit || !revised.trim() || revised === draft.text}
                  onClick={() => void saveEdit()}
                >
                  Save edit
                </Button>
              </div>
            </div>
          ) : (
            <>
              <RenderedHtml className="sky-writing-try-body" html={draftHtml} />
              <div className="sky-writing-try-card-bar">
                <div className="sky-writing-try-bar-left">
                  <Button
                    size="compact-sm"
                    leftSection={<EditIcon />}
                    disabled={Boolean(drafting) || savingEdit}
                    onClick={() => {
                      setRevised(draft.text)
                      setEditing(true)
                    }}
                  >
                    Edit to teach
                  </Button>
                  <Button size="compact-sm" onClick={() => void copyDraft()}>
                    {copied ? 'Copied' : 'Copy'}
                  </Button>
                </div>
                <span className="sky-writing-try-sandbox-note">Sandbox · never sends</span>
              </div>
            </>
          )}

          {activeEdit && (
            <div className="sky-writing-questions">
              <VoiceEditCard
                key={activeEdit.id}
                edit={activeEdit}
                dismissedKind={dismissedKind}
                onChange={(next) => {
                  setActiveEdit(next)
                  setDismissedKind(undefined)
                  void onStatusChange()
                }}
                onDismiss={(next, kind) => {
                  setActiveEdit(next)
                  setDismissedKind(kind)
                  void onStatusChange()
                }}
                onRestore={(next) => {
                  setActiveEdit(next)
                  setDismissedKind(undefined)
                  void onStatusChange()
                }}
              />
            </div>
          )}
        </section>
      )}
    </div>
  )
}
