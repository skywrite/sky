import { Button, Select } from '@mantine/core'
import { useState } from 'react'
import { prettyModel } from '#universal/ai/modelName.ts'
import { VOICE_CHAT_MODEL } from '#universal/ai/speech.ts'
import { CAN_PICK_OUTPUT } from '../../voice/devicePreferences.ts'
import { ModelIcon } from '../models/ModelIcon.tsx'
import { saveSetting, type SettingsData } from '../settings.tsx'
import { Row } from '../settingsBlocks.tsx'
import { connectionHref } from '../settingsRoutes.ts'
import { SpeechHero } from './SpeechHero.tsx'
import { deviceOptions, useDevices } from './useDevices.ts'
import { useHear } from './useHear.ts'

export function VoiceChatPane({ data, reload }: { data: SettingsData; reload: () => Promise<void> }) {
  const { playing, error, audioRef, hear, stop } = useHear()
  const { devices, chosen, choose } = useDevices()
  const [expanded, setExpanded] = useState(false)
  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState('')
  const current = data.voice.current
  const voices = [...data.voice.groups.male, ...data.voice.groups.female].filter((v) => v !== current).sort()
  const configured = data.transcription.choices.some((p) => p.provider === 'openai' && p.configured)
  const sample = (voice: string) => (
    <Button
      size="sm"
      variant={voice === current ? 'default' : 'subtle'}
      aria-label={`${playing === voice ? 'Stop' : 'Play'} ${prettyModel(voice)} sample`}
      onClick={() => (playing === voice ? stop() : hear(voice))}
    >
      {playing === voice ? (
        'Stop sample'
      ) : (
        <>
          <ModelIcon name="play" /> Play sample
        </>
      )}
    </Button>
  )
  const save = async (voice: string) => {
    if (saving) return
    setSaving(true)
    setSaveError('')
    const failure = await saveSetting('voice.voice', voice)
    if (failure) setSaveError(`Couldn’t select ${prettyModel(voice)} for calls. ${failure}`)
    else await reload()
    setSaving(false)
  }
  return (
    <>
      <SpeechHero
        tone="violet"
        icon="headphones"
        label="Sky’s speaking voice"
        title={prettyModel(current)}
        detail={`Conversation model · ${prettyModel(VOICE_CHAT_MODEL)}`}
      >
        {sample(current)}
        <small>Same passage for every voice</small>
      </SpeechHero>
      {!configured && (
        <p className="sky-model-intro">
          Voice chat and voice samples use your OpenAI API key. <a href={connectionHref('openai')}>Set up OpenAI</a>
        </p>
      )}
      {(error || saveError) && (
        <p role="alert" className="sky-set-warn">
          {saveError || error}
        </p>
      )}
      <section className="sky-speech-section">
        <h2>Compare voices</h2>
        {(expanded ? voices : voices.slice(0, 3)).map((voice) => (
          <div className="sky-voice-compare" key={voice}>
            <strong>{prettyModel(voice)}</strong>
            {sample(voice)}
            <Button
              size="sm"
              aria-label={`Use ${prettyModel(voice)} for calls`}
              disabled={saving}
              onClick={() => void save(voice)}
            >
              Use voice
            </Button>
          </div>
        ))}
        <div className="sky-speech-links">
          {voices.length > 3 && (
            <Button size="sm" variant="subtle" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
              {expanded ? 'Show fewer voices' : `Show ${voices.length - 3} more voices`}
            </Button>
          )}
          <Button variant="subtle" component="a" href="/voice/audition">
            Hear all voices in order
          </Button>
        </div>
      </section>
      <details className="sky-speech-devices">
        <summary>Devices on this browser</summary>
        <Row label="Microphone">
          <Select
            aria-label="Microphone"
            placeholder="System default"
            data={deviceOptions(devices.inputs)}
            value={chosen.input ?? null}
            onChange={(value) => choose({ input: value })}
            clearable
          />
        </Row>
        <Row label="Speaker" last>
          {CAN_PICK_OUTPUT && devices.outputs.length > 0 ? (
            <Select
              aria-label="Speaker"
              placeholder="System default"
              data={deviceOptions(devices.outputs)}
              value={chosen.output ?? null}
              onChange={(value) => choose({ output: value })}
              clearable
            />
          ) : (
            <span className="sky-set-sub">This browser uses the system speaker.</span>
          )}
        </Row>
        {devices.inputs.length === 0 && (
          <p className="sky-set-sub">Device names appear once a call has used the microphone.</p>
        )}
      </details>
      <audio ref={audioRef} autoPlay playsInline />
    </>
  )
}
