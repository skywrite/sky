import { Button, Checkbox, Modal, Textarea, TextInput } from '@mantine/core'
import { useState } from 'react'
import type { DecisionSuggestion, FutureDecision, RecordDecisionResult } from '../../../service/handler/future/types.ts'
import { useDialogTitle } from '../lib/useDialogTitle.ts'
import { EvidenceLinks } from './EvidenceLinks.tsx'
import { futureRequest } from './request.ts'

/** A call made outside the wizard. Keep the record the person opened, even if a poll gets a newer version. */
export function RecordDecisionDialog({
  item,
  suggestion,
  today,
  close,
  saved,
}: {
  item: FutureDecision
  suggestion?: DecisionSuggestion
  today: string
  close: () => void
  saved: (result: RecordDecisionResult) => Promise<void>
}) {
  const [call, setCall] = useState(suggestion?.decision ?? '')
  const [when, setWhen] = useState(suggestion?.when ?? today)
  const [why, setWhy] = useState(suggestion?.why ?? '')
  const [inForce, setInForce] = useState(false)
  const [todo, setTodo] = useState(false)
  const [step, setStep] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const ready = !!call.trim() && !!when && (!todo || !!step.trim())
  useDialogTitle(`sky · Mark as decided · ${item.title}`)
  return (
    <Modal
      opened
      title="Mark as decided"
      size="lg"
      onClose={() => {
        if (!busy) close()
      }}
      closeOnClickOutside={false}
      closeOnEscape={!busy}
    >
      <form
        className="sky-future-form sky-record-form"
        onSubmit={async (event) => {
          event.preventDefault()
          if (busy || !ready) return
          setBusy(true)
          setError('')
          try {
            const result = await futureRequest<RecordDecisionResult>(
              `/decision/${encodeURIComponent(item.name)}/decide`,
              {
                revision: item.revision,
                decision: call,
                when,
                why,
                inForce,
                firstStep: todo ? step : undefined,
              },
            )
            await saved(result)
          } catch (e) {
            setError((e as Error).message)
            setBusy(false)
          }
        }}
      >
        <div>
          <h3 className="sky-record-title">{item.title}</h3>
          {suggestion && <EvidenceLinks sources={suggestion.sources} today={today} />}
        </div>
        <Textarea
          label="What did you decide?"
          value={call}
          onChange={(e) => setCall(e.currentTarget.value)}
          data-autofocus
          maxLength={4000}
          autosize
          minRows={2}
          disabled={busy}
        />
        <TextInput
          type="date"
          label="When did you decide?"
          max={today}
          value={when}
          onChange={(e) => setWhen(e.currentTarget.value)}
          disabled={busy}
        />
        <Textarea
          label="Why? (optional)"
          value={why}
          onChange={(e) => setWhy(e.currentTarget.value)}
          maxLength={4000}
          autosize
          minRows={1}
          disabled={busy}
        />
        <Checkbox
          label="Keep this decision in force"
          description="Sky will keep this commitment in view when you make plans."
          checked={inForce}
          onChange={(e) => setInForce(e.currentTarget.checked)}
          disabled={busy}
        />
        <Checkbox
          label="Add a first step to today’s list"
          checked={todo}
          onChange={(e) => setTodo(e.currentTarget.checked)}
          disabled={busy}
        />
        {todo && (
          <TextInput
            label="What’s the first step?"
            value={step}
            onChange={(e) => setStep(e.currentTarget.value)}
            maxLength={500}
            disabled={busy}
          />
        )}
        {error && (
          <p className="sky-future-form-error" role="alert">
            {error}
          </p>
        )}
        <div className="sky-dialog-actions">
          <Button onClick={close} disabled={busy}>
            Cancel
          </Button>
          <Button variant="primary" type="submit" disabled={!ready} loading={busy}>
            Save decision
          </Button>
        </div>
      </form>
    </Modal>
  )
}
