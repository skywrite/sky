import { Button } from '@mantine/core'
import { useRef, useState, type ComponentProps } from 'react'
import type { ViewDraftAnswer } from '#lib/views/schema.ts'
import { ViewFrame, type CompiledViewPayload } from '../views/ViewFrame.tsx'
import './AppStage.css'

type Props = Pick<
  ComponentProps<typeof ViewFrame>,
  'deckEdits' | 'deckSync' | 'onDeckChange' | 'onSharedStateChange' | 'reloadKey' | 'title'
> & {
  endpoint: string
  ownerName?: string
}

/** Untrusted frames can draft an answer. Only the surrounding Sky page can address and send it. */
export function AppStage({ ownerName, endpoint, ...frame }: Props) {
  const [target, setTarget] = useState<CompiledViewPayload['feedback']>()
  const [answer, setAnswer] = useState<ViewDraftAnswer | null>(null)
  const [sent, setSent] = useState('')
  const [failure, setFailure] = useState<{ text: string; message: string }>()
  const [sending, setSending] = useState(false)
  const inFlight = useRef(false)
  const pending = useRef(new Map<string, string>())
  async function send() {
    if (!target || !ownerName || !answer || answer.ready === false || answer.text === sent || inFlight.current) return
    const { text } = answer
    const key = JSON.stringify([target.registration, target.revision, text])
    const requestId = pending.current.get(key) ?? crypto.randomUUID()
    pending.current.set(key, requestId)
    inFlight.current = true
    setSending(true)
    setFailure(undefined)
    const fallback = 'Sky could not confirm your feedback. Retry to check.'
    try {
      const response = await fetch(endpoint.replace(/\/view$/, '/answer'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ registration: target.registration, revision: target.revision, text, requestId }),
      })
      const receipt = await response.json().catch(() => null)
      if (!response.ok || receipt?.requestId !== requestId || receipt?.workId !== target.workId) {
        setFailure({ text, message: receipt?.message || fallback })
        return
      }
      pending.current.delete(key)
      setSent(text)
    } catch {
      setFailure({ text, message: fallback })
    } finally {
      inFlight.current = false
      setSending(false)
    }
  }
  return (
    <div className="sky-app-detail-stage">
      <ViewFrame {...frame} endpoint={endpoint} onFeedbackTarget={setTarget} onAnswerChange={setAnswer} />
      {ownerName && answer && (
        <div className="sky-app-feedback">
          <div className="sky-app-feedback-text">
            <p dir="auto">{answer.text}</p>
            {failure?.text === answer.text && <span role="alert">{failure.message}</span>}
          </div>
          {!target ? (
            <span role="status">Ask {ownerName} to refresh this app from Work to connect your choices.</span>
          ) : sent === answer.text ? (
            <span role="status">Sent to {ownerName}</span>
          ) : (
            <Button variant="primary" disabled={answer.ready === false} loading={sending} onClick={() => void send()}>
              Send to {ownerName}
            </Button>
          )}
        </div>
      )}
    </div>
  )
}
