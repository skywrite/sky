import { Button, Textarea } from '@mantine/core'
import { type ReactNode, useState } from 'react'
import type { WaitingRow } from '../../../service/handler/waitingOn/types.ts'
import { SendReview } from '../chat/SendReview.tsx'
import { useReply } from '../day/useReply.ts'
import { firstName } from './words.ts'

const NUDGE = '/waiting-on/_api/nudge'

/** The note that asks someone again. Sky writes it, the owner changes it, and nothing goes out before they have seen it whole. */
export function Note({
  row: { id, version, who },
  to,
  sent,
  ways,
}: {
  row: WaitingRow
  /** The messenger it goes to */
  to: string
  sent: () => void
  /** The other ways to be done with it */
  ways: ReactNode
}) {
  const reply = useReply({ id, version }, sent, undefined, NUDGE)
  const { view, busy, problem, approval, uncertain } = reply
  const draft = view?.draft
  const [edited, setEdited] = useState<string | null>(null)
  const text = edited ?? draft?.versions.at(-1)?.text ?? ''
  const writing = !draft && (busy === 'open' || busy === 'compose')
  const first = firstName(who)
  return (
    <>
      <Textarea
        className="sky-ny-draft"
        autosize
        minRows={2}
        maxRows={12}
        maxLength={4000}
        aria-label={`Your note to ${first}`}
        placeholder={writing ? `Writing a note to ${first}…` : `Write to ${first}`}
        data-writing={writing || undefined}
        disabled={writing || (busy !== undefined && busy !== 'review') || uncertain}
        value={text}
        onChange={(event) => setEdited(event.currentTarget.value)}
      />
      <div className="sky-ny-acts">
        {problem ? (
          <p className="sky-ny-effect" data-blocked role="alert">
            {problem}
          </p>
        ) : (
          <p className="sky-ny-effect">You see it once more before it goes out.</p>
        )}
        <div className="sky-ny-acts-row">
          <Button
            variant="primary"
            disabled={writing || uncertain || text.trim() === ''}
            loading={busy !== undefined && !writing}
            onClick={() => reply.reviewText(text.trim())}
          >
            Send via {to}
          </Button>
          {ways}
        </div>
      </div>
      {approval && (
        <SendReview
          review={approval.review}
          saveDraft={false}
          chooseMention={reply.choose}
          busy={busy !== undefined}
          disabled={busy !== undefined}
          cancel={reply.dismiss}
          back={reply.dismiss}
          confirm={reply.send}
        />
      )}
    </>
  )
}
