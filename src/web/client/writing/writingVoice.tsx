import { useCallback, useEffect, useRef, useState } from 'react'
import type { VoiceEditRecord, VoiceRules } from '#lib/writingVoice/types.ts'
import type { ToolAssignment } from '#universal/ai/toolAssignments.ts'
import { inPlace } from '../shell/inPlace.ts'
import { HistoryTab } from './HistoryTab.tsx'
import { LearningTab } from './LearningTab.tsx'
import { WRITING_STYLE_BASE, WRITING_STYLE_VIEWS, writingStyleRoute } from './routes.ts'
import { StyleGuideTab } from './StyleGuideTab.tsx'
import { TryGhostwriterTab } from './TryGhostwriterTab.tsx'
import { writingVoiceRequest } from './voiceApi.ts'
import { VoiceEditCard, type DismissedEditKind } from './VoiceEditCard.tsx'
import './writingVoice.css'

export { writingVoiceRequest }

const normalizeRules = (text: string) => text.replace(/\n+$/, '')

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

export type VoiceStatus = {
  rules: VoiceRules
  isDefaultRules?: boolean
  historyCount?: number
  currentVersion?: { id: string; version: number; title: string; created: string } | null
  edits: VoiceEditRecord[]
  compacting: boolean
  compactionError: string | null
}

export function WritingVoicePane({
  path = WRITING_STYLE_BASE,
  navigate,
  railHost = null,
  model,
  chatModel,
  onModelChange,
  onChatModelChange,
}: {
  path?: string
  navigate?: (path: string, replace?: boolean) => void
  railHost?: HTMLElement | null
  model: { profile: string; choices: Array<{ value: string; label: string }> }
  chatModel?: ToolAssignment
  onModelChange: (profile: string) => void
  onChatModelChange?: (assignment: ToolAssignment) => Promise<void>
}) {
  const route = writingStyleRoute(path)
  const [status, setStatus] = useState<VoiceStatus | null>(null)
  const [loadError, setLoadError] = useState('')
  const [rules, setRules] = useState('')
  const [rulesRevision, setRulesRevision] = useState('')
  const [editorKey, setEditorKey] = useState(0)
  const [historyKey, setHistoryKey] = useState(0)
  const [rawMarkdown, setRawMarkdown] = useState(false)
  const [dismissed, setDismissed] = useState<Record<string, { edit: VoiceEditRecord; kind: DismissedEditKind }>>({})

  const initialized = useRef(false)
  const rulesRef = useRef(rules)
  rulesRef.current = rules
  const savedTextRef = useRef('')

  useEffect(() => {
    if (route.canonical && navigate) navigate(route.canonical, true)
  }, [route.canonical, navigate])

  const reload = useCallback(async (syncRulesIfClean = false) => {
    const data = await writingVoiceRequest<VoiceStatus>('')
    const prevSaved = savedTextRef.current
    savedTextRef.current = data.rules.text
    setStatus(data)
    setLoadError('')
    const clean = normalizeRules(rulesRef.current) === normalizeRules(prevSaved)
    if (!initialized.current || (syncRulesIfClean && clean && data.rules.text !== rulesRef.current)) {
      initialized.current = true
      setRules(data.rules.text)
      setRulesRevision(data.rules.revision)
      setEditorKey((key) => key + 1)
    } else if (syncRulesIfClean && clean) {
      setRulesRevision(data.rules.revision)
    }
  }, [])

  useEffect(() => {
    void reload().catch((problem: unknown) =>
      setLoadError(problem instanceof Error ? problem.message : 'Writing Style could not be loaded.'),
    )
  }, [reload])

  const awaiting = Boolean(
    status?.compacting || status?.edits.some((edit) => !edit.lesson && !edit.error && (!edit.question || edit.answer)),
  )

  useEffect(() => {
    if (!awaiting) return
    const timer = setInterval(() => void reload(true).catch(() => {}), 2500)
    return () => clearInterval(timer)
  }, [awaiting, reload])

  const handleRulesSaved = async (saved: VoiceRules) => {
    const changed = saved.text !== rulesRef.current
    savedTextRef.current = saved.text
    setRules(saved.text)
    setRulesRevision(saved.revision)
    if (changed) setEditorKey((key) => key + 1)
    setHistoryKey((key) => key + 1)
    await reload()
  }

  const pendingCount = status?.edits.filter((edit) => !edit.lesson).length ?? 0

  return (
    <div className="sky-writing-settings">
      <nav className="sky-writing-tabs" aria-label="Writing Style views">
        {WRITING_STYLE_VIEWS.map((tab) => (
          <a
            key={tab.id}
            href={tab.href}
            aria-current={route.view === tab.id ? 'page' : undefined}
            onClick={(event) => {
              if (navigate) inPlace(event, () => navigate(tab.href))
            }}
          >
            <span>{tab.label}</span>
            {tab.id === 'learning' && pendingCount > 0 && (
              <span className="sky-writing-tab-badge" aria-label={`${pendingCount} pending`}>
                {pendingCount}
              </span>
            )}
            {tab.id === 'history' && (status?.historyCount ?? 0) > 1 && (
              <span className="sky-writing-tab-count">{status?.historyCount}</span>
            )}
          </a>
        ))}
      </nav>

      {loadError && (
        <p role="alert" className="sky-writing-error">
          {loadError}
        </p>
      )}

      {route.view === 'guide' && (
        <StyleGuideTab
          status={status}
          rules={rules}
          rulesRevision={rulesRevision}
          editorKey={editorKey}
          rawMarkdown={rawMarkdown}
          pendingCount={pendingCount}
          model={model}
          chatModel={chatModel}
          navigate={navigate}
          onRulesChange={setRules}
          onToggleRaw={() => {
            setRawMarkdown((current) => {
              if (current) setEditorKey((key) => key + 1)
              return !current
            })
          }}
          onReloadRules={() => {
            if (!status) return
            setRules(status.rules.text)
            setRulesRevision(status.rules.revision)
            setEditorKey((key) => key + 1)
          }}
          onRulesSaved={handleRulesSaved}
          onModelChange={onModelChange}
          onChatModelChange={onChatModelChange}
        />
      )}

      {route.view === 'learning' && (
        <LearningTab
          status={status}
          dismissed={dismissed}
          navigate={navigate}
          onEditChange={(next) => {
            setStatus((current) =>
              current
                ? { ...current, edits: current.edits.map((entry) => (entry.id === next.id ? next : entry)) }
                : current,
            )
            void reload().catch(() => {})
          }}
          onEditDismiss={(next, kind) => {
            setStatus((current) =>
              current ? { ...current, edits: current.edits.filter((entry) => entry.id !== next.id) } : current,
            )
            setDismissed((current) => ({ ...current, [next.id]: { edit: next, kind } }))
          }}
          onEditRestore={(restored) => {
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
          onRulesMerged={async () => {
            setHistoryKey((key) => key + 1)
            await reload(true)
          }}
        />
      )}

      {route.view === 'try' && <TryGhostwriterTab onStatusChange={() => reload(true)} />}

      {route.view === 'history' && (
        <HistoryTab
          currentRevision={status?.rules.revision ?? rulesRevision}
          historyKey={historyKey}
          railHost={railHost}
          onRestored={handleRulesSaved}
        />
      )}
    </div>
  )
}
