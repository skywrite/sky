import { ActionIcon } from '@mantine/core'
import { type KeyboardEvent, useRef } from 'react'
import { DictationInput } from '../day/DictationInput.tsx'
import type { DayDictation } from '../day/useEntryDictation.ts'
import { focusRaisesKeyboard } from '../shell/focusRaisesKeyboard.ts'
import './BuilderComposer.css'

export function BuilderComposer({
  name,
  value,
  placeholder,
  label,
  disabled,
  canSend,
  autoFocus,
  limit = 20000,
  action = 'Continue',
  dictation,
  onChange,
  onSend,
}: {
  name: string
  value: string
  placeholder: string
  label: string
  disabled: boolean
  canSend: boolean
  autoFocus?: boolean
  limit?: number
  action?: string
  dictation: DayDictation
  onChange: (text: string) => void
  onSend: () => void
}) {
  const inputRef = useRef<HTMLTextAreaElement>(null)
  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault()
      if (!event.repeat && canSend && !disabled && !dictation.active) onSend()
    }
  }
  return (
    <div
      className="sky-composer-shell sky-builder-composer-shell"
      onClick={(event) => {
        if (!disabled && !dictation.active && !(event.target as Element).closest('button, a, textarea')) {
          inputRef.current?.focus()
        }
      }}
    >
      <div className="sky-composer-row sky-builder-composer-row">
        <DictationInput
          inputRef={inputRef}
          dictation={dictation}
          field={{ name, text: value, setText: onChange, limit }}
          variant="unstyled"
          classNames={{ root: 'sky-input-root', input: 'sky-builder-composer-input' }}
          aria-label={label}
          placeholder={placeholder}
          minRows={1}
          maxRows={9}
          autoFocus={autoFocus && !focusRaisesKeyboard()}
          disabled={disabled}
          onKeyDown={onKeyDown}
        />
        <ActionIcon
          variant="primary"
          aria-label={action}
          aria-keyshortcuts="Enter Meta+Enter Control+Enter"
          title="Enter to send · Shift+Enter for a new line"
          disabled={disabled || dictation.active || !canSend}
          onClick={onSend}
        >
          ↑
        </ActionIcon>
      </div>
    </div>
  )
}
