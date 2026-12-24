import { Button, Textarea } from '@mantine/core'
import type { TranscriptionSettings } from '#commands/all/audio/transcript/lib/models.ts'
import { prettyModel } from '#universal/ai/modelName.ts'
import { DICTATION_MODEL } from '#universal/ai/speech.ts'
import { KeyStatus } from '../models/KeyStatus.tsx'
import { ModelIcon } from '../models/ModelIcon.tsx'
import { connectionHref } from '../settingsRoutes.ts'
import { SpeechHero } from './SpeechHero.tsx'

export function DictationPane({
  settings,
  navigate,
}: {
  settings: TranscriptionSettings
  navigate: (to: string) => void
}) {
  const configured = settings.choices.some((item) => item.provider === 'openai' && item.configured)
  return (
    <>
      <SpeechHero
        tone="mint"
        icon="mic"
        label="Dictation model"
        title={prettyModel(DICTATION_MODEL)}
        detail="OpenAI · Live speech to text"
      >
        <KeyStatus configured={configured} />
        {!configured && (
          <Button size="sm" onClick={() => navigate(connectionHref('openai'))}>
            Set up OpenAI
          </Button>
        )}
      </SpeechHero>
      <section className="sky-speech-section">
        <h2>After you stop</h2>
        <p>Sky checks the names it heard against your notebook. You can edit the draft before saving.</p>
        <Textarea
          className="sky-dictation-example"
          label="Example to-do"
          description="Try editing this sample."
          defaultValue="Review the draft on Thursday."
          autosize
          minRows={2}
        />
        <p className="sky-model-footnote">
          <ModelIcon name="info" />
          Available in Done Today, To-dos, Reminders, Most Important, and the Groups canvas.
        </p>
      </section>
    </>
  )
}
