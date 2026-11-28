import type { TranscriptionSettings } from '#commands/all/audio/transcript/lib/models.ts'

/** The overview reads the saved preference without probing the host for installed models. */
export function fileEngine(settings: TranscriptionSettings) {
  const local = settings.value.startsWith('macwhisper/')
  const choice = settings.choices.find((item) =>
    local ? item.provider === 'macwhisper' : item.value === settings.value,
  )
  const model = local ? settings.value.slice('macwhisper/'.length) : (choice?.model ?? settings.value)
  return {
    choice,
    local,
    label: local ? 'MacWhisper' : (choice?.label ?? 'Provider unavailable'),
    model: local && model === 'default' ? 'Automatic local model' : model,
  }
}
