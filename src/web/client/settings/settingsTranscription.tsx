import { Button, Modal, Select } from '@mantine/core'
import { useEffect, useRef, useState } from 'react'
import type { MacWhisperModels, TranscriptionSettings } from '#commands/all/audio/transcript/lib/models.ts'
import { KeyStatus } from './models/KeyStatus.tsx'
import { ModelIcon } from './models/ModelIcon.tsx'
import { taskHref } from './models/routes.ts'
import { saveSetting } from './settings.tsx'
import { SettingsListRow } from './SettingsListRow.tsx'
import { connectionHref, fileProviderHref, fileProviderOf, speechHref } from './settingsRoutes.ts'
import { fileEngine } from './speech/fileEngine.ts'
import { SpeechHero } from './speech/SpeechHero.tsx'

type FileChoice = TranscriptionSettings['choices'][number]
const labelOf = (choice: FileChoice) => (choice.provider === 'macwhisper' ? 'MacWhisper' : choice.label)
const limitOf = (choice: FileChoice) =>
  choice.maxUploadMb === null ? 'No provider upload limit' : `${choice.maxUploadMb} MB per file`

export function TranscriptionPane({
  settings,
  path,
  reload,
  navigate,
}: {
  settings: TranscriptionSettings
  path: string
  reload: () => Promise<void>
  navigate: (to: string, replace?: boolean) => void
}) {
  const active = fileEngine(settings)
  const provider = fileProviderOf(path)
  const editing = settings.choices.find((p) => p.provider === provider)
  const opened = useRef<string | null>(null)
  const [catalog, setCatalog] = useState<MacWhisperModels | null>(null)
  const [refresh, setRefresh] = useState(0)
  const [notice, setNotice] = useState('')
  const needsLocalModels = active.local || provider === 'macwhisper'
  useEffect(() => {
    if (!needsLocalModels) return
    const controller = new AbortController()
    setCatalog(null)
    void fetch('/settings/_api/transcription/macwhisper', { signal: controller.signal })
      .then(async (r) => {
        const result = (await r.json()) as MacWhisperModels
        if (!r.ok) throw new Error(result.error ?? 'Could not load MacWhisper models.')
        if (!controller.signal.aborted) setCatalog(result)
      })
      .catch((error: unknown) => {
        if (!controller.signal.aborted)
          setCatalog({
            available: false,
            models: [],
            error: error instanceof Error ? error.message : 'Could not load MacWhisper models.',
          })
      })
    return () => controller.abort()
  }, [needsLocalModels, refresh])
  const open = (choice: FileChoice) => {
    setNotice('')
    opened.current = fileProviderHref(choice.provider)
    navigate(opened.current)
  }
  const close = () => {
    if (opened.current === path) window.history.back()
    else navigate(speechHref('file-transcription'), true)
  }
  const automatic = catalog?.models.find((m) => m.current) ?? catalog?.models[0]
  const activeLocal =
    settings.value === 'macwhisper/default'
      ? automatic
      : catalog?.models.find((m) => `macwhisper/${m.id}` === settings.value)
  const effective =
    active.local && activeLocal
      ? `${settings.value === 'macwhisper/default' ? 'Automatic · ' : ''}${activeLocal.name}`
      : active.model
  return (
    <>
      <SpeechHero
        tone={active.local ? 'mint' : 'blue'}
        icon={active.local ? 'laptop' : 'cloud'}
        label="File transcription provider"
        title={active.label}
        detail={`${active.local ? 'On the Mac running Sky' : 'Cloud'} · ${effective}`}
      >
        {active.local ? (
          <span>
            {!catalog ? 'Checking installed models…' : activeLocal ? 'Local model ready' : 'Local model unavailable'}
          </span>
        ) : (
          active.choice && <KeyStatus configured={active.choice.configured} />
        )}
        {active.choice && <small>{limitOf(active.choice)}</small>}
      </SpeechHero>
      <section className="sky-speech-section">
        <h2>Providers for files</h2>
        {settings.choices.map((p) => (
          <SettingsListRow
            key={p.provider}
            label={labelOf(p)}
            ariaLabel={`Configure ${labelOf(p)}`}
            icon={p.provider === 'macwhisper' ? 'laptop' : 'cloud'}
            tone={p.provider === 'macwhisper' ? 'mint' : 'blue'}
            description={p.provider === 'macwhisper' ? 'On the Mac running Sky' : 'Cloud'}
            href={fileProviderHref(p.provider)}
            onOpen={() => open(p)}
            value={
              active.choice?.provider === p.provider ? 'Selected' : p.apiKeyEnv && !p.configured ? 'Needs API key' : ''
            }
          />
        ))}
        <p className="sky-model-footnote">
          <ModelIcon name="info" />A resumed file import keeps its saved transcript. Choose Start over in the import to
          transcribe it again.
        </p>
        {notice && (
          <p role="status" className="sky-set-success">
            {notice}
          </p>
        )}
      </section>
      <div className="sky-speech-related">
        <Button variant="subtle" onClick={() => navigate(taskHref('meeting-summary'))}>
          <ModelIcon name="notes" /> Meeting summary model
        </Button>
        <p>Choose what writes the notes once a meeting has a transcript.</p>
      </div>
      {editing && (
        <FileProviderDialog
          key={editing.provider}
          choice={editing}
          current={settings.value}
          catalog={catalog}
          refresh={() => {
            setCatalog(null)
            setRefresh((n) => n + 1)
          }}
          onClose={close}
          onSaved={async () => {
            await reload()
            if (location.pathname === path) {
              close()
              setNotice('Saved for new file transcriptions.')
            }
          }}
        />
      )}
    </>
  )
}

function FileProviderDialog({
  choice,
  current,
  catalog,
  refresh,
  onClose,
  onSaved,
}: {
  choice: FileChoice
  current: string
  catalog: MacWhisperModels | null
  refresh: () => void
  onClose: () => void
  onSaved: () => Promise<void>
}) {
  const local = choice.provider === 'macwhisper'
  const label = labelOf(choice)
  const [value, setValue] = useState(local && current.startsWith('macwhisper/') ? current : choice.value)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const automatic = catalog?.models.find((m) => m.current) ?? catalog?.models[0]
  const models = [
    { value: 'macwhisper/default', label: automatic ? `Automatic · ${automatic.name}` : 'Automatic' },
    ...(catalog?.models.map((m) => ({
      value: `macwhisper/${m.id}`,
      label: `${m.name}${m.size ? ' · ' + m.size : ''}`,
    })) ?? []),
  ]
  const missing = local && catalog?.available && !models.some((m) => m.value === value)
  if (missing) models.push({ value, label: 'Saved model unavailable' })
  const ready = local ? catalog?.available && !!catalog.models.length && !missing : choice.configured
  const save = async () => {
    if (busy || !ready) return
    setBusy(true)
    setError('')
    const failure = await saveSetting('ai.models.transcription', value)
    if (failure) setError(`Couldn’t select ${label} for files. ${failure}`)
    else await onSaved()
    setBusy(false)
  }
  return (
    <Modal
      opened
      centered
      title={label}
      onClose={() => !busy && onClose()}
      closeOnEscape={!busy}
      closeOnClickOutside={!busy}
      classNames={{ inner: 'sky-sheet-inner', content: 'sky-sheet-content' }}
    >
      <div className="sky-model-form">
        <p className="sky-model-intro">
          {local
            ? 'Transcribe imported files on the Mac running Sky, including imports you start from your phone.'
            : `Send the audio from imported files to ${label} for transcription.`}
        </p>
        <div className="sky-task-effective">
          <small>{local ? 'Transcription location' : 'Transcription model'}</small>
          <strong>{local ? 'The Mac running Sky' : choice.model}</strong>
          <a href={choice.docsUrl} target="_blank" rel="noreferrer">
            {limitOf(choice)}
          </a>
        </div>
        {local ? (
          <>
            <Select
              label="Installed model"
              aria-label="MacWhisper model"
              classNames={{ option: 'sky-sheet-option' }}
              allowDeselect={false}
              searchable
              data={models}
              value={value}
              onChange={(v) => {
                if (v) setValue(v)
              }}
              disabled={busy || !catalog?.models.length}
            />
            <p className="sky-model-caption">
              Automatic uses MacWhisper’s selected local model or the first installed model.
            </p>
            {!catalog && <p role="status">Loading MacWhisper models…</p>}
            {catalog?.error && (
              <p role="alert" className="sky-set-warn">
                {catalog.error}
              </p>
            )}
            {catalog?.available && !catalog.models.length && (
              <p>Download a local transcription model in MacWhisper, then refresh the models here.</p>
            )}
            {missing && (
              <p role="alert" className="sky-set-warn">
                The saved model is no longer installed. Choose an installed model or download it again in MacWhisper.
              </p>
            )}
            <Button variant="subtle" onClick={refresh} disabled={!catalog || busy}>
              Refresh models
            </Button>
          </>
        ) : (
          <>
            <KeyStatus configured={choice.configured} />
            {!choice.configured &&
              (choice.provider === 'openai' ? (
                <p>
                  Add your API key in{' '}
                  <a href={connectionHref('openai')} target="_blank" rel="noreferrer">
                    Connections › OpenAI
                  </a>
                  , then return here.
                </p>
              ) : (
                <p>
                  Add <code>{choice.apiKeyEnv}</code> to the Sky service environment and restart the service. Your
                  current provider will keep transcribing files.
                </p>
              ))}
          </>
        )}
        {error && (
          <p role="alert" className="sky-set-warn">
            {error}
          </p>
        )}
        <div className="sky-dialog-actions">
          <Button disabled={busy} onClick={onClose}>
            {ready ? 'Cancel' : 'Back to providers'}
          </Button>
          <Button variant="primary" loading={busy} disabled={!ready} onClick={() => void save()}>
            {choice.value === current || (local && current.startsWith('macwhisper/'))
              ? 'Save provider'
              : `Use ${label}`}
          </Button>
        </div>
      </div>
    </Modal>
  )
}
