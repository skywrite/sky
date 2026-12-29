import { Button, TextInput } from '@mantine/core'
import { type FormEvent, useState } from 'react'
import './SlideEditorPanel.css'

export interface ViewTweakBarProps {
  title: string
  canUndoTweak: boolean
  onTweak: (instruction: string) => Promise<string>
  onUndoTweak: () => Promise<void>
}

/** Compact inline tweak bar for kept (non-slide) Apps on `/apps/<slug>`. */
export function ViewTweakBar({ title, canUndoTweak, onTweak, onUndoTweak }: ViewTweakBarProps) {
  const [instruction, setInstruction] = useState('')
  const [tweaking, setTweaking] = useState(false)
  const [undoing, setUndoing] = useState(false)
  const [statusMessage, setStatusMessage] = useState('')
  const [errorMessage, setErrorMessage] = useState('')

  async function handleSubmit(event: FormEvent) {
    event.preventDefault()
    const trimmed = instruction.trim()
    if (!trimmed || tweaking) return
    setTweaking(true)
    setErrorMessage('')
    setStatusMessage('')
    try {
      const summary = await onTweak(trimmed)
      setInstruction('')
      setStatusMessage(summary || 'Updated App.')
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Could not tweak this App.')
    } finally {
      setTweaking(false)
    }
  }

  async function handleUndo() {
    if (undoing) return
    setUndoing(true)
    setErrorMessage('')
    setStatusMessage('')
    try {
      await onUndoTweak()
      setStatusMessage('Restored previous version.')
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Could not undo tweak.')
    } finally {
      setUndoing(false)
    }
  }

  return (
    <section className="sky-slide-editor" aria-label={`Tweak ${title}`}>
      <form className="sky-slide-editor-tweak" onSubmit={(event) => void handleSubmit(event)}>
        <TextInput
          className="sky-slide-editor-tweak-input"
          size="sm"
          aria-label="Tweak this App with Sky"
          placeholder="Ask Sky to tweak this App… (e.g. add a target line or change chart colors)"
          value={instruction}
          disabled={tweaking}
          onChange={(event) => setInstruction(event.currentTarget.value)}
        />
        <Button type="submit" variant="primary" size="xs" disabled={!instruction.trim()} loading={tweaking}>
          Tweak App
        </Button>
        {canUndoTweak && (
          <Button variant="subtle" size="xs" loading={undoing} onClick={() => void handleUndo()}>
            Undo tweak
          </Button>
        )}
      </form>
      {statusMessage && (
        <p className="sky-slide-editor-status" role="status">
          {statusMessage}
        </p>
      )}
      {errorMessage && (
        <p className="sky-slide-editor-error" role="alert">
          {errorMessage}
        </p>
      )}
    </section>
  )
}
