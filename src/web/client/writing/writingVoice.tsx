import { Button, Select, Textarea, TextInput } from '@mantine/core'
import { useCallback, useEffect, useRef, useState } from 'react'
import type { VoiceDraft, VoiceEditRecord, VoiceRules } from '#lib/writingVoice/types.ts'
import { toolHref } from '../settings/models/routes.ts'
import { Block } from '../settings/settingsBlocks.tsx'
import { writingVoiceRequest } from './voiceApi.ts'
import { VoiceEditCard, type DismissedEditKind } from './VoiceEditCard.tsx'
import './writingVoice.css'

export { writingVoiceRequest }

/** One unresolved question (or recent confirmation / undo strip) at a time, shared by Chat, Today and Outbox. */
export function WritingVoiceQuestions({
  source,
  refreshKey,
  polling = false,
}: {
  source: string
  refreshKey?: string | number
  polling?: boolean
}) {
  const [examples, setExamples] = useState<VoiceEditRecord[]>([])
  const [error, setError] = useState('')
  const [learned, setLearned] = useState<VoiceEditRecord | null>(null)
  const [dismissed, setDismissed] = useState<{ edit: VoiceEditRecord; kind: DismissedEditKind } | null>(null)
  const awaiting = examples.some(
    (example) => !example.lesson && !example.error && (!example.question || example.answer),
  )

  useEffect(() => {
    let active = true
    const load = () =>
      writingVoiceRequest<{ edits: VoiceEditRecord[] }>(`/edits?source=${encodeURIComponent(source)}`)
        .then((data) => {
          if (!active) return
          setExamples(data.edits)
          setLearned((current) => {
            if (!current) return null
            const updated = data.edits.find((entry) => entry.id === current.id)
            return updated ?? current
          })
          setDismissed((current) =>
            current && data.edits.some((entry) => !entry.lesson && entry.id !== current.edit.id) ? null : current,
          )
          setError('')
        })
        .catch((problem: unknown) => {
          if (active) setError(problem instanceof Error ? problem.message : 'Writing questions could not be loaded.')
        })
    void load()
    const timer = polling || awaiting ? setInterval(() => void load(), 3000) : undefined
    return () => {
      active = false
      clearInterval(timer)
    }
  }, [source, refreshKey, polling, awaiting])

  useEffect(() => {
    setExamples([])
    setLearned(null)
    setDismissed(null)
    setError('')
  }, [source])

  const active = examples.find((entry) => !entry.lesson) ?? learned
  const card = active ?? dismissed?.edit ?? null
  if (!card) return null

  return (
    <div className="sky-writing-questions">
      <VoiceEditCard
        key={card.id}
        edit={card}
        collapsible
        dismissedKind={active ? undefined : dismissed?.kind}
        onChange={(next) => {
          setExamples((current) => current.map((entry) => (entry.id === next.id ? next : entry)))
          if (next.lesson) {
            setLearned(next)
            setDismissed(null)
          }
        }}
        onDismiss={(next, kind) => {
          setExamples((current) => current.filter((entry) => entry.id !== next.id))
          setLearned((current) => (current?.id === next.id ? null : current))
          setDismissed({ edit: next, kind })
        }}
        onRestore={(next) => {
          setDismissed(null)
          setExamples((current) => [next, ...current.filter((entry) => entry.id !== next.id)])
          if (next.lesson) setLearned(next)
        }}
      />
      {error && (
        <p role="alert" className="sky-writing-error">
          {error}
        </p>
      )}
    </div>
  )
}

type VoiceStatus = {
  rules: VoiceRules
  edits: VoiceEditRecord[]
  compacting: boolean
  compactionError: string | null
}

export function WritingVoicePane({
  model,
  onModelChange,
}: {
  model: { profile: string; choices: Array<{ value: string; label: string }> }
  onModelChange: (profile: string) => void
}) {
  const [status, setStatus] = useState<VoiceStatus | null>(null)
  const [dismissed, setDismissed] = useState<Record<string, { edit: VoiceEditRecord; kind: DismissedEditKind }>>({})
  const [rules, setRules] = useState('')
  const [rulesRevision, setRulesRevision] = useState('')
  const [error, setError] = useState('')
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)
  const [meaning, setMeaning] = useState('')
  const [drafting, setDrafting] = useState<AbortController | null>(null)
  const [medium, setMedium] = useState('Email')
  const [original, setOriginal] = useState('')
  const [revised, setRevised] = useState('')
  const initialized = useRef(false)

  const reload = useCallback(async () => {
    const data = await writingVoiceRequest<VoiceStatus>('')
    setStatus(data)
    if (!initialized.current) {
      setRules(data.rules.text)
      setRulesRevision(data.rules.revision)
      initialized.current = true
    }
  }, [])

  useEffect(() => {
    void reload().catch((problem: unknown) =>
      setError(problem instanceof Error ? problem.message : 'Writing voice could not be loaded.'),
    )
  }, [reload])

  useEffect(() => {
    if (!status?.compacting) return
    const timer = setInterval(() => void reload().catch(() => {}), 2500)
    return () => clearInterval(timer)
  }, [status?.compacting, reload])

  useEffect(() => () => drafting?.abort(), [drafting])

  const act = async (work: () => Promise<void>) => {
    if (busy) return
    setBusy(true)
    setError('')
    setNote('')
    try {
      await work()
      await reload()
    } catch (problem) {
      setError(problem instanceof Error ? problem.message : 'Sky could not complete this step.')
    } finally {
      setBusy(false)
    }
  }

  const write = () =>
    act(async () => {
      const stop = new AbortController()
      setDrafting(stop)
      try {
        const result = await writingVoiceRequest<VoiceDraft>('/draft', 'POST', { meaning, medium }, stop.signal)
        setOriginal(result.draft)
        setRevised(result.draft)
      } catch (problem) {
        if (!stop.signal.aborted) throw problem
        setNote('Draft canceled.')
      } finally {
        setDrafting(null)
      }
    })

  const activeIds = new Set(status?.edits.map((edit) => edit.id) ?? [])
  const dismissedList = Object.values(dismissed).filter((entry) => !activeIds.has(entry.edit.id))
  const hasEdits = Boolean((status?.edits.length ?? 0) > 0 || dismissedList.length > 0)

  return (
    <div className="sky-writing-settings">
      {error && (
        <p role="alert" className="sky-writing-error">
          {error}
        </p>
      )}
      {note && <p role="status">{note}</p>}

      <Block
        head="Writing Rules"
        note="Prose, words, punctuation, characters, and formatting. Add context when a preference applies only to certain messages."
      >
        <Textarea
          label="Your writing rules"
          value={rules}
          onChange={(event) => setRules(event.currentTarget.value)}
          autosize
          minRows={8}
          maxRows={24}
          maxLength={80_000}
          disabled={!status || busy}
        />
        <div className="sky-writing-actions">
          <Button
            variant="primary"
            disabled={!status || busy || rules === status.rules.text}
            onClick={() =>
              void act(async () => {
                const saved = await writingVoiceRequest<VoiceRules>('/rules', 'PUT', {
                  text: rules,
                  revision: rulesRevision,
                })
                setRules(saved.text)
                setRulesRevision(saved.revision)
                setNote('Writing rules saved.')
              })
            }
          >
            Save rules
          </Button>
          {status && status.rules.revision !== rulesRevision && (
            <Button
              disabled={busy}
              onClick={() => {
                setRules(status.rules.text)
                setRulesRevision(status.rules.revision)
              }}
            >
              Load updated rules
            </Button>
          )}
        </div>
      </Block>
      <Block
        head="Try your voice"
        note="Give Sky the meaning, then revise its draft. Sky will ask one question to understand your edit."
      >
        <TextInput
          label="Medium"
          value={medium}
          onChange={(event) => setMedium(event.currentTarget.value)}
          maxLength={80}
        />
        <Textarea
          label="What do you want to say?"
          value={meaning}
          onChange={(event) => setMeaning(event.currentTarget.value)}
          autosize
          minRows={3}
          maxLength={40_000}
        />
        <div className="sky-writing-actions">
          {drafting ? (
            <Button onClick={() => drafting.abort()}>Stop drafting</Button>
          ) : (
            <Button disabled={busy || !meaning.trim() || !medium.trim()} onClick={() => void write()}>
              Draft in my voice
            </Button>
          )}
        </div>
        {original && (
          <>
            <Textarea
              label="Revise the draft"
              value={revised}
              onChange={(event) => setRevised(event.currentTarget.value)}
              autosize
              minRows={3}
              maxLength={40_000}
            />
            <div className="sky-writing-actions">
              <Button
                variant="primary"
                disabled={busy || !revised.trim() || original === revised}
                onClick={() =>
                  void act(async () => {
                    await writingVoiceRequest('/edits', 'POST', {
                      original,
                      revised,
                      medium,
                      context: meaning.slice(0, 8000),
                    })
                    setOriginal('')
                    setRevised('')
                    setNote('Your edit is saved as a draft. Answer the question below to teach Sky why you changed it.')
                  })
                }
              >
                Learn from this revision
              </Button>
            </div>
          </>
        )}
      </Block>
      <Block
        head="Learning From Your Revisions"
        note="Sky learns from your drafts: each edit keeps your wording, your reason, and the lesson. After eight lessons, Sky folds them into your rules. The drafts keep their history."
      >
        {status?.compactionError && (
          <p role="alert">Folding lessons into your rules paused: {status.compactionError} Your drafts keep them.</p>
        )}
        <div className="sky-writing-actions">
          <Button
            disabled={busy || status?.compacting || !status?.edits.some((edit) => edit.lesson)}
            onClick={() =>
              void act(async () => {
                const result = await writingVoiceRequest<{ compacted: number }>('/compact', 'POST', {})
                setNote(`${result.compacted} lessons folded into your writing rules.`)
              })
            }
          >
            {status?.compacting ? 'Folding lessons into your rules…' : 'Fold lessons into my rules'}
          </Button>
        </div>
        {status && !hasEdits && <p className="sky-set-note">Your edits will appear here as Sky learns your voice.</p>}
        <div className="sky-writing-queue">
          {status?.edits.map((edit) => (
            <VoiceEditCard
              key={edit.id}
              edit={edit}
              showFullContext
              onChange={(next) => {
                setStatus((current) =>
                  current
                    ? { ...current, edits: current.edits.map((entry) => (entry.id === next.id ? next : entry)) }
                    : current,
                )
                void reload().catch(() => {})
              }}
              onDismiss={(next, kind) => {
                setStatus((current) =>
                  current ? { ...current, edits: current.edits.filter((entry) => entry.id !== next.id) } : current,
                )
                setDismissed((current) => ({ ...current, [next.id]: { edit: next, kind } }))
              }}
            />
          ))}
          {dismissedList.map(({ edit, kind }) => (
            <VoiceEditCard
              key={edit.id}
              edit={edit}
              dismissedKind={kind}
              onChange={() => {}}
              onRestore={(restored) => {
                setDismissed((current) => {
                  const next = { ...current }
                  delete next[restored.id]
                  return next
                })
                setStatus((current) =>
                  current
                    ? {
                        ...current,
                        edits: [restored, ...current.edits.filter((entry) => entry.id !== restored.id)],
                      }
                    : current,
                )
                void reload().catch(() => {})
              }}
            />
          ))}
        </div>
      </Block>
      <details className="sky-set-disclosure">
        <summary>Writing Model</summary>
        <Block
          head="Writing Model"
          note="Used for writing outside chat, including Outbox drafts and background learning from your edits."
        >
          <Select
            label="Model configuration"
            searchable
            allowDeselect={false}
            value={model.profile}
            data={
              model.choices.some((choice) => choice.value === model.profile)
                ? model.choices
                : [
                    { value: model.profile, label: `Unavailable configuration: ${model.profile}`, disabled: true },
                    ...model.choices,
                  ]
            }
            onChange={(value) => value && onModelChange(value)}
            disabled={busy}
            nothingFoundMessage="No matching model configurations"
          />
          <p className="sky-set-note">
            Choose the model for <a href={toolHref('me_voice')}>Ghostwriter in chat</a> under AI → Models → By Tool.
          </p>
        </Block>
      </details>
    </div>
  )
}
