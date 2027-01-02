import { BuilderComposer } from '../../conversation/BuilderComposer.tsx'
import type { DayDictation } from '../../day/useEntryDictation.ts'

export function InterviewComposer({
  first,
  text,
  hasSuggestions,
  change,
  dictation,
  busy,
  disabled,
  send,
}: {
  first: boolean
  text: string
  hasSuggestions: boolean
  change: (text: string) => void
  dictation: DayDictation
  busy: boolean
  disabled: boolean
  send: () => void
}) {
  const input = (
    <BuilderComposer
      name={first ? 'description' : 'answer'}
      label={first ? 'What would you like to hand off?' : 'Your answer'}
      placeholder={
        first
          ? 'Describe what your agent should take care of…'
          : hasSuggestions
            ? 'Add details or reply…'
            : 'Revise the brief or reply…'
      }
      autoFocus
      action="Send"
      value={text}
      limit={first ? 4000 : 2000}
      disabled={busy}
      canSend={!disabled}
      dictation={dictation}
      onChange={change}
      onSend={send}
    />
  )
  return first ? (
    input
  ) : (
    <div className="sky-composer-zone">
      <div className="sky-composer sky-builder-reply-composer">{input}</div>
    </div>
  )
}
