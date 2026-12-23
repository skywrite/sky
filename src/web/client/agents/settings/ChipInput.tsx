import { useId, useState, type KeyboardEvent } from 'react'

export function ChipInput({
  label,
  description,
  placeholder,
  values,
  onChange,
  disabled,
  validate,
  error,
}: {
  label: string
  description?: string
  placeholder?: string
  values: string[]
  onChange: (next: string[]) => void
  disabled?: boolean
  validate?: (item: string) => string | undefined
  error?: string
}) {
  const id = useId()
  const [draft, setDraft] = useState('')
  const [localError, setLocalError] = useState('')

  function commit(raw: string) {
    const pieces = raw
      .split(',')
      .map((part) => part.trim())
      .filter(Boolean)
    if (!pieces.length) {
      setDraft('')
      setLocalError('')
      return
    }
    const next = [...values]
    for (const item of pieces) {
      const issue = validate?.(item)
      if (issue) {
        setLocalError(issue)
        return
      }
      if (!next.includes(item)) next.push(item)
    }
    setLocalError('')
    setDraft('')
    onChange(next)
  }

  function onKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === 'Enter' || event.key === ',') {
      event.preventDefault()
      commit(draft)
    } else if (event.key === 'Backspace' && !draft && values.length) {
      onChange(values.slice(0, -1))
      setLocalError('')
    }
  }

  const shownError = localError || error

  return (
    <div className="sky-as-chip-field">
      <label className="sky-as-chip-label" htmlFor={id}>
        {label}
      </label>
      {description && <p className="sky-as-chip-desc">{description}</p>}
      <div className="sky-as-chip-list" data-invalid={Boolean(shownError) || undefined}>
        {values.map((item) => (
          <span key={item} className="sky-as-chip-item">
            <span>{item}</span>
            <button
              type="button"
              disabled={disabled}
              aria-label={'Remove ' + item}
              onClick={() => {
                setLocalError('')
                onChange(values.filter((value) => value !== item))
              }}
            >
              ×
            </button>
          </span>
        ))}
        <input
          id={id}
          className="sky-as-chip-input"
          value={draft}
          disabled={disabled}
          placeholder={values.length ? 'Add another…' : placeholder}
          onChange={(event) => {
            setDraft(event.currentTarget.value)
            if (localError) setLocalError('')
          }}
          onKeyDown={onKeyDown}
          onBlur={() => {
            if (draft.trim()) commit(draft)
          }}
        />
      </div>
      {shownError && (
        <p className="sky-as-field-error" role="alert">
          {shownError}
        </p>
      )}
    </div>
  )
}
