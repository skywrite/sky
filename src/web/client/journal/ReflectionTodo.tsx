import { Button, Modal, TextInput } from '@mantine/core'
import { useRef, useState } from 'react'

export function ReflectionTodo({
  day,
  answer,
  onClose,
  onAdded,
}: {
  day: string
  answer: string
  onClose(): void
  onAdded(): void
}) {
  const [text, setText] = useState(answer.trim().split('\n')[0])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const request = useRef<{ text: string; id: string } | null>(null)
  const add = async () => {
    if (!text.trim() || busy) return
    setBusy(true)
    setError('')
    if (request.current?.text !== text) request.current = { text, id: crypto.randomUUID() }
    try {
      const response = await fetch(`/day/${day}/item/add`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ kind: 'todos', category: 'Personal', text, requestId: request.current.id }),
      })
      if (!response.ok) throw new Error((await response.json()).error ?? 'Could not add this to-do. Try again.')
      onAdded()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not add this to-do. Try again.')
    } finally {
      setBusy(false)
    }
  }
  return (
    <Modal
      opened
      onClose={() => {
        if (!busy) onClose()
      }}
      title="Add a personal to-do"
    >
      <form
        className="sky-journal-custom"
        onSubmit={(event) => {
          event.preventDefault()
          void add()
        }}
      >
        <TextInput
          label={`Action for ${day}`}
          value={text}
          maxLength={4000}
          disabled={busy}
          onChange={(event) => setText(event.currentTarget.value)}
          data-autofocus
        />
        {error && <p role="alert">{error}</p>}
        <Button type="submit" variant="primary" loading={busy} disabled={!text.trim() || text.length > 4000}>
          Add to day
        </Button>
      </form>
    </Modal>
  )
}
