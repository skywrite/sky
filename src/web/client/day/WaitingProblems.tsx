import './WaitingProblems.css'
import { Button } from '@mantine/core'
import type { WaitingChange } from '../offline/waiting.ts'

/** What a change was, in words: `Tick “Review the Atlas outline”`. */
export function changeWords(change: WaitingChange): string {
  if (change.op === 'add') return `Add “${change.input.text}”`
  if (change.op === 'clear') return `Clear the reminder “${change.row.text}”`
  return `${change.done ? 'Tick' : 'Untick'} “${change.row.text}”`
}

/** Why the Mac would not make a change, in plain words. */
export function refusalWords(change: WaitingChange): string {
  if (change.problem?.why === 'summarized') return 'That day has its summary now, so it can no longer change.'
  if (change.problem?.why === 'changed') return 'It changed on your Mac in the meantime.'
  return change.problem?.message ?? 'Your Mac could not save it.'
}

/**
 * The changes made while the Mac was out of reach that it then refused. Each is named, with why,
 * and stays here until the person deals with it: nothing they did is dropped unseen. A new row
 * can go to today instead; a tick is made again on the day as it is now.
 */
export function WaitingProblems({
  refused,
  today,
  onDismiss,
  onAddToToday,
}: {
  refused: WaitingChange[]
  /** The open day, `YYYY-MM-DD`: a change made on another day says which */
  today: string
  onDismiss: (change: WaitingChange) => void
  onAddToToday: (change: WaitingChange) => void
}) {
  if (refused.length === 0) return null
  return (
    <div className="sky-waiting-problems" role="status" aria-live="polite">
      <div className="sky-waiting-problems-head">
        {refused.length === 1
          ? '1 change made while your Mac was out of reach was not saved'
          : `${refused.length} changes made while your Mac was out of reach were not saved`}
      </div>
      {refused.map((change) => (
        <div className="sky-waiting-problem" key={change.id}>
          <span className="sky-waiting-problem-words">
            {changeWords(change)}
            {change.ymd === today ? '' : ` on ${change.ymd}`}
            <span className="sky-waiting-problem-why">{refusalWords(change)}</span>
          </span>
          <span className="sky-waiting-problem-actions">
            {change.op === 'add' && change.ymd !== today && (
              <Button size="compact-sm" onClick={() => onAddToToday(change)}>
                Add to today
              </Button>
            )}
            <Button variant="secondary" size="compact-sm" onClick={() => onDismiss(change)}>
              Dismiss
            </Button>
          </span>
        </div>
      ))}
    </div>
  )
}
