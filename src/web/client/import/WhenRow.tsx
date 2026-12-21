import { type RefObject, useId, useLayoutEffect, useRef, useState } from 'react'
import { isWhen, whenText } from './whenText.ts'

/** When it happened: in a person's words, and as `YYYY-MM-DD HH:MM` while being edited. */
export function WhenRow({
  value,
  todayYmd,
  note,
  problem,
  disabled,
  input,
  onChange,
  onInvalid,
}: {
  value: string
  todayYmd: string | null
  /** Where the time came from, and what wins over it */
  note: string
  /** Why the time cannot be used; opens the editor */
  problem: string | null
  disabled: boolean
  /** The editor, for the dialog to send focus to */
  input: RefObject<HTMLInputElement | null>
  onChange: (when: string) => void
  /** Left with something that is not a time */
  onInvalid: () => void
}) {
  const id = useId()
  const [editing, setEditing] = useState(false)
  const before = useRef(value)
  const trigger = useRef<HTMLButtonElement>(null)
  const backToTrigger = useRef(false)

  useLayoutEffect(() => {
    if (problem) setEditing(true)
  }, [problem])

  useLayoutEffect(() => {
    if (editing) {
      input.current?.focus()
      // The day is usually right, so typing replaces the time.
      input.current?.setSelectionRange(11, input.current.value.length)
    } else if (backToTrigger.current) trigger.current?.focus()
    backToTrigger.current = false
  }, [editing, input])

  const close = (returnFocus: boolean) => {
    backToTrigger.current = returnFocus
    setEditing(false)
  }
  const leave = () => {
    const settle = () => (isWhen(value) ? close(false) : onInvalid())
    // The press that took the focus has yet to land. Settling now would move its button out from under it.
    if (document.querySelector(':active')) window.addEventListener('mouseup', () => setTimeout(settle), { once: true })
    else settle()
  }

  return (
    <div className="sky-prop-row">
      <span className="sky-prop-name" id={`${id}-name`}>
        When
      </span>
      <div className="sky-prop-val">
        {editing ? (
          <input
            ref={input}
            className="sky-when-input"
            value={value}
            aria-label="When"
            aria-describedby={`${id}-note`}
            aria-invalid={problem !== null}
            placeholder="YYYY-MM-DD HH:MM"
            autoComplete="off"
            disabled={disabled}
            // Escape leaves the editor, not the dialog around it.
            data-mantine-stop-propagation="true"
            onChange={(event) => onChange(event.target.value)}
            onBlur={leave}
            onKeyDown={(event) => {
              if (event.key === 'Enter') {
                // Focus goes to the button this row turns back into, which the same key would press again.
                event.preventDefault()
                if (isWhen(value)) close(true)
                else onInvalid()
              } else if (event.key === 'Escape') {
                onChange(before.current)
                close(true)
              }
            }}
          />
        ) : (
          <button
            ref={trigger}
            id={`${id}-edit`}
            type="button"
            className="sky-when-trigger"
            aria-labelledby={`${id}-name ${id}-edit`}
            disabled={disabled}
            onClick={() => {
              before.current = value
              setEditing(true)
            }}
          >
            <span>{whenText(value, todayYmd)}</span>
            <span className="sky-when-edit">Edit</span>
          </button>
        )}
      </div>
      {editing && (
        <div className="sky-prop-row-note" id={`${id}-note`} role={problem ? 'alert' : undefined}>
          {problem ?? note}
        </div>
      )}
    </div>
  )
}
