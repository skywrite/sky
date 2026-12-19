import { ActionIcon } from '@mantine/core'
import { useRef } from 'react'
import { DictationInput } from '../../day/DictationInput.tsx'
import type { DayDictation } from '../../day/useEntryDictation.ts'

export function InterviewComposer({
  first,
  text,
  selected,
  change,
  dictation,
  busy,
  disabled,
  send,
}: {
  first: boolean
  text: string
  selected: boolean
  change: (text: string) => void
  dictation: DayDictation
  busy: boolean
  disabled: boolean
  send: () => void
}) {
  const input = useRef<HTMLTextAreaElement>(null)
  return (
    <div className="sky-composer-zone">
      <div className="sky-composer">
        <div
          className="sky-composer-shell"
          onClick={(e) => {
            if (e.target instanceof Element && !e.target.closest('button, a')) input.current?.focus()
          }}
        >
          <div className="sky-composer-row">
            <DictationInput
              inputRef={input}
              autoFocus={!busy && window.matchMedia('(pointer: fine)').matches}
              dictation={dictation}
              field={{ name: first ? 'description' : 'answer', text, setText: change, limit: first ? 4000 : 2000 }}
              aria-label={first ? 'What would you like to hand off?' : 'Your answer'}
              placeholder={first ? 'Tell me in your own words…' : selected ? 'Add any details…' : 'Reply to Sky…'}
              minRows={1}
              maxRows={8}
              disabled={busy}
              onKeyDown={(e) => {
                if (
                  e.key !== 'Enter' ||
                  e.shiftKey ||
                  e.nativeEvent.isComposing ||
                  window.matchMedia('(pointer: coarse)').matches
                )
                  return
                e.preventDefault()
                if (!disabled && !e.repeat) send()
              }}
            />
            <ActionIcon variant="primary" aria-label="Send" title="Send" disabled={disabled} onClick={send}>
              ↑
            </ActionIcon>
          </div>
        </div>
      </div>
    </div>
  )
}
