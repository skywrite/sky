import { useState } from 'react'
import { groupByDay, type MadeAttempt, type MadeItem } from './items.ts'
import { MadeAttemptRow } from './MadeAttemptRow.tsx'
import { MadeRow } from './MadeRow.tsx'
import { isFresh } from './seen.ts'

/** How many made things show before "Show older": a long history stays quick to open. */
const PAGE = 60

/**
 * The list: what stopped and needs the person first, then what is being made, then everything made,
 * newest first under the day it was made.
 */
export function MadeList({
  items,
  making,
  stopped,
  picked,
  seen,
  isKept,
  onPick,
  onDelete,
  onDismiss,
  navigate,
}: {
  items: MadeItem[]
  making: MadeAttempt[]
  stopped: MadeAttempt[]
  /** The made thing whose details are showing */
  picked: string | null
  /** The newest making time this browser had seen when the page opened */
  seen: string | null
  /** The thing is in Reference Files too */
  isKept: (item: MadeItem) => boolean
  onPick: (id: string) => void
  /** Take a made thing off the list, from its own row */
  onDelete: (item: MadeItem) => void
  onDismiss: (id: string) => void
  navigate: (to: string) => void
}) {
  const [shown, setShown] = useState(PAGE)
  const visible = items.slice(0, shown)
  const rest = items.length - visible.length
  // A day cut by the page still says how much it holds in all.
  const perDay = new Map<string, number>()
  for (const item of items) perDay.set(item.day, (perDay.get(item.day) ?? 0) + 1)
  return (
    <>
      {stopped.length > 0 && (
        <section className="sky-made-group" aria-label="Needs You">
          <h2 className="sky-made-day">Needs You</h2>
          {stopped.map((attempt) => (
            <MadeAttemptRow
              key={attempt.id}
              attempt={attempt}
              state="failed"
              navigate={navigate}
              onDismiss={() => onDismiss(attempt.id)}
            />
          ))}
        </section>
      )}
      {making.length > 0 && (
        <section className="sky-made-group" aria-label="Making Now">
          <h2 className="sky-made-day">Making Now</h2>
          {making.map((attempt) => (
            <MadeAttemptRow key={attempt.id} attempt={attempt} state="working" navigate={navigate} />
          ))}
        </section>
      )}
      {groupByDay(visible).map((group) => (
        <section key={group.day} className="sky-made-group" aria-label={group.label}>
          <h2 className="sky-made-day">
            {group.label}
            <span className="sky-count">{perDay.get(group.day)}</span>
          </h2>
          {group.items.map((item) => (
            <MadeRow
              key={item.id}
              item={item}
              picked={item.id === picked}
              fresh={isFresh(item.created, seen)}
              kept={isKept(item)}
              onPick={() => onPick(item.id)}
              onDelete={() => onDelete(item)}
            />
          ))}
        </section>
      ))}
      {rest > 0 && (
        <button type="button" className="sky-showlink sky-made-older" onClick={() => setShown(shown + PAGE)}>
          Show {Math.min(rest, PAGE)} older
        </button>
      )}
    </>
  )
}
