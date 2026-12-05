import { Button } from '@mantine/core'
import { type FormEvent, useState } from 'react'

/** The one place a list takes typing: a quiet line at its end. Enter adds the line and keeps the field. */
export function PlanAddRow({
  label,
  placeholder = label,
  disabled,
  onAdd,
}: {
  /** What the field adds, as its name: "Add a priority" */
  label: string
  /** The words shown in the empty field, when shorter than its name */
  placeholder?: string
  disabled: boolean
  onAdd: (text: string) => void
}) {
  const [text, setText] = useState('')
  const submit = (event: FormEvent) => {
    event.preventDefault()
    if (!text.trim() || disabled) return
    onAdd(text)
    setText('')
  }
  return (
    <form className="sky-wplan-add" onSubmit={submit}>
      <span aria-hidden="true">＋</span>
      <input
        type="text"
        aria-label={label}
        placeholder={`${placeholder}…`}
        value={text}
        maxLength={400}
        disabled={disabled}
        enterKeyHint="done"
        onChange={(event) => setText(event.target.value)}
      />
      {text.trim() && (
        <Button type="submit" size="sm" disabled={disabled}>
          Add
        </Button>
      )}
    </form>
  )
}
