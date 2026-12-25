import { ActionIcon, Button } from '@mantine/core'
import { type ReactNode, useLayoutEffect, useRef, useState } from 'react'
import { DictationInput } from '../../day/DictationInput.tsx'
import type { DayDictation } from '../../day/useEntryDictation.ts'

export function InterviewComposer({
  first,
  attachment,
  label,
  limit,
  text,
  hasSuggestions,
  change,
  dictation,
  busy,
  disabled,
  send,
}: {
  first: boolean
  attachment?: ReactNode
  label?: string
  limit?: number
  text: string
  hasSuggestions: boolean
  change: (text: string) => void
  dictation: DayDictation
  busy: boolean
  disabled: boolean
  send: () => void
}) {
  const [expanded, expand] = useState(false)
  const input = useRef<HTMLTextAreaElement>(null)
  const row = useRef<HTMLDivElement>(null)
  // Keep the action next to a growing answer. Stay expanded on blur so a pointer
  // down on Continue can't move the button out from under the click.
  useLayoutEffect(() => {
    if (!expanded && !dictation.active) return
    const target = row.current
    if (!target) return
    const observer = new ResizeObserver(() => target.scrollIntoView({ block: 'nearest' }))
    observer.observe(target)
    return () => observer.disconnect()
  }, [expanded, dictation.active])
  const shortcut = 'Meta+Enter Control+Enter'
  const hint = '⌘ Enter or Ctrl Enter'
  const entry = (
    <DictationInput
      inputRef={input}
      dictation={dictation}
      field={{ name: first ? 'description' : 'answer', text, setText: change, limit: limit ?? (first ? 4000 : 2000) }}
      aria-label={label ?? (first ? 'What would you like to hand off?' : 'Your answer')}
      placeholder={first ? 'Tell me in your own words…' : hasSuggestions ? 'Add details…' : 'Reply to Sky…'}
      minRows={expanded ? 3 : 1}
      maxRows={9}
      disabled={busy}
      onFocus={() => expand(true)}
      onKeyDown={(e) => {
        if (e.key !== 'Enter' || !(e.metaKey || e.ctrlKey) || e.nativeEvent.isComposing) return
        e.preventDefault()
        if (!disabled && !e.repeat) send()
      }}
    />
  )
  if (!first)
    return (
      <div ref={row} className="builder-answer-actions">
        {attachment}
        {entry}
        <Button
          variant="primary"
          aria-keyshortcuts={shortcut}
          title={'Continue · ' + hint}
          disabled={disabled}
          onClick={send}
        >
          Continue
        </Button>
      </div>
    )
  return (
    <div className="sky-composer-zone" ref={row}>
      <div className="sky-composer">
        <div
          className="sky-composer-shell"
          onClick={(e) => {
            if (e.target instanceof Element && e.currentTarget.contains(e.target) && !e.target.closest('button, a'))
              input.current?.focus()
          }}
        >
          <div className="sky-composer-row">
            {attachment}
            {entry}
            <ActionIcon
              variant="primary"
              aria-label="Send"
              aria-keyshortcuts={shortcut}
              title={'Send · ' + hint}
              disabled={disabled}
              onClick={send}
            >
              ↑
            </ActionIcon>
          </div>
        </div>
      </div>
    </div>
  )
}
