import { prettyModel } from '#universal/ai/modelName.ts'
import { DICTATION_MODEL, VOICE_CHAT_MODEL } from '#universal/ai/speech.ts'
import type { SettingsData } from '../settings.tsx'
import { SettingsListRow } from '../SettingsListRow.tsx'
import { SPEECH_PAGES, speechHref } from '../settingsRoutes.ts'
import { fileEngine } from './fileEngine.ts'
import './SpeechAudioPane.css'

export function SpeechAudioPane({ data, navigate }: { data: SettingsData; navigate: (to: string) => void }) {
  const file = fileEngine(data.transcription)
  const details = {
    'file-transcription': {
      icon: 'audioFile',
      tone: 'blue',
      description: 'Turn speech in an imported audio or video file into a transcript.',
      title: file.label,
      detail: file.model,
    },
    'voice-chat': {
      icon: 'headphones',
      tone: 'violet',
      description: 'Talk with Sky in a live call. Sky answers out loud.',
      title: prettyModel(VOICE_CHAT_MODEL),
      detail: `${prettyModel(data.voice.current)} voice`,
    },
    dictation: {
      icon: 'mic',
      tone: 'mint',
      description: 'Use the mic in a Day field to enter text you can edit.',
      title: prettyModel(DICTATION_MODEL),
      detail: 'OpenAI',
    },
  } as const
  return (
    <div className="sky-speech-list">
      {SPEECH_PAGES.map((page) => {
        const item = details[page.id]
        const href = speechHref(page.id)
        return (
          <SettingsListRow
            key={page.id}
            {...item}
            label={page.label}
            ariaLabel={`Open ${page.label}`}
            href={href}
            onOpen={() => navigate(href)}
            value={
              <>
                <strong>{item.title}</strong>
                <small>{item.detail}</small>
              </>
            }
          />
        )
      })}
    </div>
  )
}
