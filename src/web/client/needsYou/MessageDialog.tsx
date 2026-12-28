import { Button } from '@mantine/core'
import { useCallbackRef } from '@mantine/hooks'
import { useState } from 'react'
import type { NeedsResponseItem } from '#lib/needsResponse/types.ts'
import type { NeedsResponseMoveKind } from '../../../service/handler/day/needsResponseMove.ts'
import { ReplyDialog } from '../day/ReplyDialog.tsx'
import { ask } from './api.ts'
import type { DialogProps } from './dialog.ts'
import { Options } from './Options.tsx'

/** A message, in the reply dialog Today uses, with the answers a decision comes down to and the other ways out. */
export function MessageDialog({
  need,
  today,
  waiting,
  picked,
  close,
  select,
  navigate,
  settled,
  setAside,
}: DialogProps<'message'> & {
  /** Every message on the page, in its order */
  waiting: NeedsResponseItem[]
  select: (message: NeedsResponseItem) => void
}) {
  const { message, answers = [] } = need
  const [chosen, setChosen] = useState(picked)
  const [problem, setProblem] = useState('')
  const [busyAction, setBusyAction] = useState<'aside' | 'open' | NeedsResponseMoveKind | null>(null)
  const busy = busyAction !== null
  const attempt = async (action: NonNullable<typeof busyAction>, work: () => Promise<unknown>) => {
    if (busy) return
    setBusyAction(action)
    setProblem('')
    try {
      await work()
    } catch (error) {
      setProblem(error instanceof Error ? error.message : String(error))
    } finally {
      setBusyAction(null)
    }
  }
  const { sender, source } = message
  // The reply dialog reads the conversation again whenever this function changes, so it never does.
  const sent = useCallbackRef(() => settled(`You answered ${sender} in ${source}.`))
  const aside = (...args: Parameters<typeof setAside>) => void attempt('aside', () => setAside(...args))
  const move = (kind: NeedsResponseMoveKind) =>
    void attempt(kind, async () => {
      const requestId = crypto.randomUUID()
      const result = await ask<{ undo: string; kind: NeedsResponseMoveKind; category: string }>(
        '/day/needs-response/move',
        {
          id: message.id,
          version: message.version,
          kind,
          day: today,
          requestId,
          ...(need.repeats?.length ? { repeats: need.repeats } : {}),
        },
      )
      const destination = kind === 'reminders' ? 'Reminders' : `${result.category} To-dos`
      settled(`Moved ${sender} to ${destination}.`, '/', () =>
        ask('/day/needs-response/move/undo', { id: result.undo }),
      )
    })
  return (
    <ReplyDialog
      item={message}
      items={waiting}
      close={() => {
        if (!busy) close()
      }}
      select={(next) => {
        if (!busy) select(next)
      }}
      navigate={navigate}
      open={({ id }) => void attempt('open', () => ask('/day/needs-response/open', { id }))}
      onSent={sent}
      answer={chosen === null ? undefined : answers[chosen]?.says}
      choices={
        answers.length > 0 && (
          <Options
            options={answers.map(({ short, says }) => ({ label: short, detail: says }))}
            chosen={chosen}
            carried={picked}
            choose={setChosen}
          />
        )
      }
      ways={
        <div className="sky-ny-acts">
          {problem && (
            <p className="sky-ny-effect" data-blocked role="alert">
              {problem}
            </p>
          )}
          <div className="sky-ny-acts-row">
            <Button disabled={busy} onClick={() => aside('done', `You answered ${sender}.`)}>
              I answered it
            </Button>
            <Button disabled={busy} loading={busyAction === 'todos'} onClick={() => move('todos')}>
              Move to To-dos
            </Button>
            <Button disabled={busy} loading={busyAction === 'reminders'} onClick={() => move('reminders')}>
              Move to Reminders
            </Button>
            <Button disabled={busy} onClick={() => aside('later', `${need.line.text} Comes back tomorrow.`)}>
              Tomorrow
            </Button>
            <Button disabled={busy} onClick={() => aside('not-mine', `${need.line.text} Not for you.`)}>
              Not for me
            </Button>
          </div>
        </div>
      }
    />
  )
}
