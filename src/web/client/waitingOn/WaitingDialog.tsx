import { Button } from '@mantine/core'
import { useCallbackRef } from '@mantine/hooks'
import { useState } from 'react'
import type { SettleWay, WaitingRow } from '../../../service/handler/waitingOn/types.ts'
import { Sheet } from '../needsYou/Sheet.tsx'
import { AnswerLink } from './AnswerLink.tsx'
import { Facts } from './Facts.tsx'
import { Note } from './Note.tsx'
import { firstName } from './words.ts'

/** Everything about one thing: what was said, the note that asks again, and the ways to be done with it. */
export function WaitingDialog({
  row,
  close,
  settle,
  bringBack,
  nudged,
  navigate,
}: {
  row: WaitingRow
  close: () => void
  settle: (how: SettleWay) => Promise<void>
  bringBack: () => Promise<void>
  /** The note went out */
  nudged: () => void
  navigate: (path: string) => void
}) {
  const { group, to, answer, who, line, note, facts } = row
  const slipped = group === 'off' || group === 'quiet'
  const [asking, setAsking] = useState(slipped && !row.nudged && !answer)
  const [busy, setBusy] = useState<string | null>(null)
  const [problem, setProblem] = useState('')
  // The note is loaded again whenever this function changes, so it never does.
  const sent = useCallbackRef(nudged)
  const way = (label: string, run: () => Promise<void>) => (
    <Button
      key={label}
      disabled={busy !== null && busy !== label}
      loading={busy === label}
      onClick={() => {
        setBusy(label)
        setProblem('')
        void run()
          .catch((error: Error) => setProblem(error.message))
          .finally(() => setBusy(null))
      }}
    >
      {label}
    </Button>
  )
  const ways =
    group === 'delivered' ? (
      way('It’s not done', bringBack)
    ) : (
      <>
        {way('I have it', () => settle('have'))}
        {way('Let it go', () => settle('drop'))}
        {slipped && !row.nudged && way('Tomorrow', () => settle('tomorrow'))}
        {slipped && !row.nudged && way('Next week', () => settle('week'))}
      </>
    )
  return (
    <Sheet need={{ line }} why={note || undefined} close={close} navigate={navigate}>
      <Facts facts={facts} navigate={navigate} />
      {problem && (
        <p className="sky-ny-effect" data-blocked role="alert">
          {problem}
        </p>
      )}
      {asking && to ? (
        <Note row={row} to={to} sent={sent} ways={ways} />
      ) : (
        <div className="sky-ny-acts">
          {answer && <p className="sky-ny-effect">Sky sees your answer the next time it checks.</p>}
          {slipped && !answer && !to && (
            <p className="sky-ny-effect">Sky has no chat with {firstName(who)} to send a note in.</p>
          )}
          <div className="sky-ny-acts-row">
            {answer && <AnswerLink answer={answer} navigate={navigate} />}
            {group === 'track' && to && <Button onClick={() => setAsking(true)}>Ask how it’s going</Button>}
            {ways}
          </div>
        </div>
      )}
    </Sheet>
  )
}
