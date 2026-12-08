import { Button, SegmentedControl } from '@mantine/core'
import { useState } from 'react'
import { prettyModel } from '#universal/ai/modelName.ts'
import {
  DEFAULT_PODCAST_VOICES,
  PODCAST_VOICE_GROUPS,
  podcastVoiceInfo,
  type PodcastHost,
  type PodcastVoice,
  type PodcastVoiceGender,
  type PodcastVoiceInfo,
} from '#universal/ai/podcastVoices.ts'
import { PODCAST_MODEL } from '#universal/ai/speech.ts'
import { KeyStatus } from '../models/KeyStatus.tsx'
import { ModelIcon } from '../models/ModelIcon.tsx'
import { saveSetting, type SettingsData } from '../settings.tsx'
import { connectionHref } from '../settingsRoutes.ts'
import { PREVIEW_VOICE_COUNT, visibleVoices } from './podcastOrder.ts'
import { SpeechHero } from './SpeechHero.tsx'
import { pairSampleId, usePodcastSample, voiceSampleId } from './usePodcastSample.ts'
import './PodcastPane.css'

type GenderFilter = 'all' | PodcastVoiceGender

const HOST_META: Readonly<Record<PodcastHost, { label: string; role: string }>> = {
  A: { label: 'Host A', role: 'Asks and reacts' },
  B: { label: 'Host B', role: 'Explains and answers' },
}

const GENDER_LABEL: Readonly<Record<PodcastVoiceGender, string>> = {
  female: 'Female',
  male: 'Male',
}

export function PodcastPane({
  data,
  reload,
  navigate,
}: {
  data: SettingsData
  reload: () => Promise<void>
  navigate: (to: string) => void
}) {
  const podcast = data.podcast ?? {
    model: PODCAST_MODEL,
    configured: false,
    voices: { ...DEFAULT_PODCAST_VOICES },
    groups: PODCAST_VOICE_GROUPS,
  }
  const { voices, groups, configured, model } = podcast
  const { activeId, phase, error, audioRef, playVoice, playPair, stop, onAudioEnded, onAudioError } = usePodcastSample()
  const [filter, setFilter] = useState<GenderFilter>('all')
  const [expanded, setExpanded] = useState<Record<PodcastVoiceGender, boolean>>({ female: false, male: false })
  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState('')

  const pairId = pairSampleId(voices.A, voices.B)
  const pairPlaying = activeId === pairId && phase === 'playing'
  const pairLoading = activeId === pairId && phase === 'loading'
  const sameVoice = voices.A === voices.B

  const selectVoice = async (host: PodcastHost, voice: PodcastVoice) => {
    if (saving || voices[host] === voice) return
    setSaving(true)
    setSaveError('')
    const failure = await saveSetting(`podcast.voices.${host}`, voice)
    if (failure) setSaveError(`Couldn’t select ${voice} for ${HOST_META[host].label}. ${failure}`)
    else await reload()
    setSaving(false)
  }

  const swapHosts = async () => {
    if (saving || sameVoice) return
    stop()
    setSaving(true)
    setSaveError('')
    const nextA = voices.B
    const nextB = voices.A
    const firstFailure = await saveSetting('podcast.voices.A', nextA)
    if (firstFailure) {
      setSaveError(`Couldn’t swap podcast hosts. ${firstFailure}`)
      await reload()
      setSaving(false)
      return
    }
    const secondFailure = await saveSetting('podcast.voices.B', nextB)
    if (secondFailure) setSaveError(`Couldn’t swap Host B to ${nextB}. ${secondFailure}`)
    await reload()
    setSaving(false)
  }

  const sampleButton = (voice: PodcastVoice, variant: 'default' | 'subtle' = 'subtle', ariaTarget: string = voice) => {
    const id = voiceSampleId(voice)
    const isLoading = activeId === id && phase === 'loading'
    const isPlaying = activeId === id && phase === 'playing'
    return (
      <Button
        size="sm"
        variant={isPlaying || isLoading ? 'default' : variant}
        aria-label={`${isPlaying ? 'Stop' : isLoading ? 'Cancel' : 'Play'} ${ariaTarget} sample`}
        onClick={() => playVoice(voice)}
      >
        {isLoading ? (
          'Loading…'
        ) : isPlaying ? (
          <>
            <ModelIcon name="stop" /> Stop sample
          </>
        ) : (
          <>
            <ModelIcon name="play" /> Play sample
          </>
        )}
      </Button>
    )
  }

  const groupsToShow: PodcastVoiceGender[] = filter === 'all' ? ['female', 'male'] : [filter]
  const activeVoices = [voices.A, voices.B]

  return (
    <>
      <SpeechHero
        tone="orange"
        icon="podcast"
        label="Podcast host voices"
        title={`${voices.A} & ${voices.B}`}
        detail={`Google · ${prettyModel(model)}`}
      >
        <div className="sky-podcast-hero-actions">
          <Button
            size="sm"
            variant="default"
            aria-label={
              pairPlaying
                ? 'Stop host conversation sample'
                : pairLoading
                  ? 'Cancel host conversation sample'
                  : 'Play host conversation sample'
            }
            onClick={() => playPair(voices.A, voices.B)}
          >
            {pairLoading ? (
              'Loading sample…'
            ) : pairPlaying ? (
              <>
                <ModelIcon name="stop" /> Stop sample
              </>
            ) : (
              <>
                <ModelIcon name="play" /> Play conversation sample
              </>
            )}
          </Button>
          <Button
            size="sm"
            variant="subtle"
            disabled={saving || sameVoice}
            aria-label="Swap Host A and Host B voices"
            onClick={() => void swapHosts()}
          >
            <ModelIcon name="swap" /> Swap hosts
          </Button>
        </div>
        {configured ? <small>Applies to new episodes</small> : <KeyStatus configured={false} />}
      </SpeechHero>

      {!configured && (
        <p className="sky-model-intro">
          Podcasts and voice samples use your Gemini API key.{' '}
          <a
            href={connectionHref('gemini')}
            onClick={(event) => {
              if (event.button || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return
              event.preventDefault()
              navigate(connectionHref('gemini'))
            }}
          >
            Set up Gemini
          </a>
        </p>
      )}

      {(error || saveError) && (
        <p role="alert" className="sky-set-warn">
          {saveError || error}
        </p>
      )}

      <div className="sky-podcast-hosts" aria-label="Selected podcast hosts">
        {(['A', 'B'] as const).map((host) => {
          const voice = voices[host]
          const info = podcastVoiceInfo(voice)
          return (
            <article className="sky-podcast-host-card" key={host}>
              <div className="sky-podcast-host-head">
                <span className="sky-podcast-host-tag">{HOST_META[host].label}</span>
                <span className="sky-podcast-host-role">{HOST_META[host].role}</span>
              </div>
              <div className="sky-podcast-host-voice">
                <div>
                  <strong>{voice}</strong>
                  {info && (
                    <small>
                      {GENDER_LABEL[info.gender]} · {info.style}
                    </small>
                  )}
                </div>
                {sampleButton(voice, 'default', `${HOST_META[host].label} (${voice})`)}
              </div>
            </article>
          )
        })}
      </div>

      {sameVoice && (
        <p className="sky-model-footnote">
          <ModelIcon name="info" />
          Both hosts currently use {voices.A}. Choose a different voice for Host A or Host B so they sound distinct.
        </p>
      )}

      <section className="sky-speech-section">
        <div className="sky-podcast-compare-head">
          <h2>Compare voices</h2>
          <SegmentedControl
            size="sm"
            aria-label="Filter voices by gender"
            value={filter}
            onChange={(value) => setFilter(value as GenderFilter)}
            data={[
              { value: 'all', label: 'All' },
              { value: 'female', label: 'Female' },
              { value: 'male', label: 'Male' },
            ]}
          />
        </div>
        <p className="sky-podcast-compare-lead">
          Every voice reads the same short podcast line so you can compare tone and pace across female and male voices.
        </p>

        {groupsToShow.map((gender) => {
          const list: readonly PodcastVoiceInfo[] = groups[gender]
          const isExpanded = filter !== 'all' || expanded[gender]
          const shown = visibleVoices(list, activeVoices, isExpanded)
          const hiddenCount = list.length - shown.length
          return (
            <div className="sky-podcast-group" key={gender} data-gender={gender}>
              <div className="sky-podcast-group-head">
                <h3>{GENDER_LABEL[gender]}</h3>
                <small>{list.length} voices</small>
              </div>
              {shown.map((voice) => {
                const isHostA = voices.A === voice.name
                const isHostB = voices.B === voice.name
                return (
                  <div className="sky-podcast-voice" key={voice.name}>
                    <div className="sky-podcast-voice-info">
                      <strong>{voice.name}</strong>
                      <small>{voice.style}</small>
                    </div>
                    <div className="sky-podcast-voice-actions">
                      {sampleButton(voice.name)}
                      <Button
                        size="sm"
                        variant={isHostA ? 'primary' : 'default'}
                        aria-pressed={isHostA}
                        aria-label={`Use ${voice.name} for Host A`}
                        disabled={saving}
                        onClick={() => void selectVoice('A', voice.name)}
                      >
                        Host A
                      </Button>
                      <Button
                        size="sm"
                        variant={isHostB ? 'primary' : 'default'}
                        aria-pressed={isHostB}
                        aria-label={`Use ${voice.name} for Host B`}
                        disabled={saving}
                        onClick={() => void selectVoice('B', voice.name)}
                      >
                        Host B
                      </Button>
                    </div>
                  </div>
                )
              })}
              {filter === 'all' && list.length > PREVIEW_VOICE_COUNT && (hiddenCount > 0 || expanded[gender]) && (
                <div className="sky-speech-links">
                  <Button
                    size="sm"
                    variant="subtle"
                    aria-expanded={expanded[gender]}
                    onClick={() => setExpanded((current) => ({ ...current, [gender]: !current[gender] }))}
                  >
                    {expanded[gender] ? `Show fewer ${gender} voices` : `Show ${hiddenCount} more ${gender} voices`}
                  </Button>
                </div>
              )}
            </div>
          )
        })}

        <p className="sky-model-footnote">
          <ModelIcon name="info" />
          Samples are cached on this Mac after the first play. Changes take effect on the next episode Sky records.
        </p>
      </section>

      <audio ref={audioRef} onEnded={onAudioEnded} onError={onAudioError} />
    </>
  )
}
