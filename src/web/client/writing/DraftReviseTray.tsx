import { Button, Textarea, UnstyledButton } from '@mantine/core'
import { useEffect, useRef, useState } from 'react'

export interface ReviseChip {
  label: string
  instruction: string
}

export const DEFAULT_REVISE_CHIPS: readonly ReviseChip[] = [
  { label: 'Shorter', instruction: 'Make this shorter and tighter while keeping the key points.' },
  { label: 'Warmer', instruction: 'Make this warmer and more personable while staying natural.' },
  { label: 'More direct', instruction: 'Make this more direct and concise.' },
  { label: 'Add context', instruction: 'Add brief helpful context so the reader has what they need.' },
]

export function DraftReviseTray({
  chips = DEFAULT_REVISE_CHIPS,
  selection,
  onClearSelection,
  busy,
  disabled = false,
  onRewrite,
  onStop,
  onClose,
  onOpenThread,
}: {
  chips?: readonly ReviseChip[]
  selection: string | null
  onClearSelection: () => void
  busy: boolean
  disabled?: boolean
  onRewrite: (instruction: string, selection?: string) => void
  onStop?: () => void
  onClose: () => void
  onOpenThread?: () => void
}) {
  const [instruction, setInstruction] = useState('')
  const input = useRef<HTMLTextAreaElement>(null)
  useEffect(() => {
    input.current?.focus()
  }, [selection])

  const submit = () => {
    const trimmed = instruction.trim()
    if (busy || disabled || !trimmed) return
    onRewrite(trimmed, selection ?? undefined)
    setInstruction('')
  }

  return (
    <div
      className="sky-writing-revise-tray"
      role="region"
      aria-label="Revise with Ghostwriter"
      onKeyDown={(event) => {
        if (event.key === 'Escape' && !busy && !event.nativeEvent.isComposing) {
          event.preventDefault()
          event.stopPropagation()
          onClose()
        }
      }}
    >
      <div className="sky-writing-revise-top">
        <div className="sky-writing-revise-chips">
          {chips.map((chip) => (
            <UnstyledButton
              key={chip.label}
              type="button"
              className="sky-writing-revise-chip"
              disabled={busy || disabled}
              onClick={() => onRewrite(chip.instruction, selection ?? undefined)}
            >
              {chip.label}
            </UnstyledButton>
          ))}
        </div>
        <div className="sky-writing-revise-meta">
          {onOpenThread && (
            <UnstyledButton
              type="button"
              className="sky-writing-revise-link"
              disabled={busy || disabled}
              onClick={onOpenThread}
            >
              Open thread ↗
            </UnstyledButton>
          )}
          {busy && onStop ? (
            <UnstyledButton type="button" className="sky-writing-revise-link" onClick={onStop}>
              Stop
            </UnstyledButton>
          ) : (
            <UnstyledButton type="button" className="sky-writing-revise-link" disabled={busy} onClick={onClose}>
              Done
            </UnstyledButton>
          )}
        </div>
      </div>
      {selection && (
        <div className="sky-writing-selection-pill">
          <span>Revising: “{selection}”</span>
          <UnstyledButton
            type="button"
            className="sky-writing-selection-clear"
            aria-label="Clear selected text"
            disabled={busy}
            onClick={onClearSelection}
          >
            ×
          </UnstyledButton>
        </div>
      )}
      <form
        className="sky-writing-revise-form"
        onSubmit={(event) => {
          event.preventDefault()
          submit()
        }}
      >
        <Textarea
          ref={input}
          className="sky-writing-revise-input"
          autosize
          minRows={1}
          maxRows={4}
          maxLength={4000}
          aria-label="Directions for Ghostwriter"
          placeholder={selection ? 'How should Ghostwriter rewrite this part?' : 'Tell Ghostwriter what to change…'}
          disabled={busy || disabled}
          value={instruction}
          onChange={(event) => setInstruction(event.currentTarget.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
              event.preventDefault()
              submit()
            }
          }}
        />
        <Button size="sm" variant="primary" type="submit" disabled={disabled || !instruction.trim()} loading={busy}>
          Rewrite
        </Button>
      </form>
    </div>
  )
}
