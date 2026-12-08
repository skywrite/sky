import { type CSSProperties, useEffect } from 'react'
import { Cross } from '../day/day.tsx'
import { Grip } from './Grip.tsx'
import { PlanAddRow } from './PlanAddRow.tsx'
import {
  addPriority,
  movePriority,
  originWords,
  removePriority,
  renamePriority,
  restorePriority,
  weekWords,
} from './planFlow.ts'
import { useDragSort } from './useDragSort.ts'
import { useEntrance } from './useEntrance.ts'
import type { PlanFlow } from './usePlanFlow.ts'

/** Step one: the standing order. Each line is dragged into place, typed over, or removed. */
export function PlanPriorities({
  flow,
  locked,
  onSorting,
  onEditing,
}: {
  flow: PlanFlow
  locked: boolean
  /** A row is in hand, or no longer: while one is, Escape belongs to the drag */
  onSorting: (sorting: boolean) => void
  /** A line is being typed over: while it is, Escape cancels the edit instead of closing the dialog */
  onEditing: (editing: boolean) => void
}) {
  const { priorities, leftOut, stackFrom } = flow.state
  const last = weekWords(stackFrom)
  const entering = useEntrance()
  const sort = useDragSort(
    priorities.map((priority) => priority.id),
    (id, to) => flow.change((state) => movePriority(state, id, to)),
    { disabled: locked, scroller: '.sky-mi-scroll' },
  )
  const sorting = sort.lifted !== null
  useEffect(() => {
    onSorting(sorting)
    return () => onSorting(false)
  }, [sorting, onSorting])
  useEffect(() => () => onEditing(false), [onEditing])
  return (
    <>
      <div className="sky-wplan-ask">
        <h2 id="sky-wplan-question">What comes first right now?</h2>
        <p>
          This order carries from week to week.{' '}
          {last
            ? `You last set it in ${last}, so Sky brought it up to date.`
            : priorities.length
              ? 'Sky drew it from your goals and the last week.'
              : 'Add what matters most, in order.'}
        </p>
      </div>
      <ol
        className="sky-wplan-list sky-wplan-priorities"
        aria-labelledby="sky-wplan-question"
        data-entering={entering || undefined}
        {...sort.list}
      >
        {priorities.map((priority, index) => {
          const row = sort.row(priority.id)
          return (
            <li
              className="sky-wplan-row sky-wplan-priority"
              key={priority.id}
              {...row}
              style={{ ...row.style, '--sky-wplan-order': index } as CSSProperties}
            >
              <button
                type="button"
                className="sky-wplan-grip"
                aria-label={`Reorder “${priority.text}”`}
                title="Drag to reorder. Use Up and Down arrow keys when focused."
                disabled={locked}
                {...sort.grip(priority.id)}
              >
                <span className="sky-num">{sort.place(priority.id) + 1}</span>
                <Grip />
              </button>
              <span className="sky-wplan-copy" {...sort.body(priority.id)}>
                <span>
                  <span
                    className="sky-wplan-text"
                    role="textbox"
                    aria-label={`Priority ${index + 1}`}
                    contentEditable={!locked}
                    suppressContentEditableWarning
                    spellCheck
                    onFocus={() => onEditing(true)}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter') {
                        event.preventDefault()
                        event.currentTarget.blur()
                      } else if (event.key === 'Escape') {
                        event.preventDefault()
                        event.stopPropagation()
                        event.currentTarget.textContent = priority.text
                        event.currentTarget.blur()
                      }
                    }}
                    onBlur={(event) => {
                      onEditing(false)
                      const next = (event.currentTarget.textContent ?? '').replace(/\s+/g, ' ').trim()
                      if (next && next !== priority.text) {
                        event.currentTarget.textContent = next
                        flow.change((state) => renamePriority(state, priority.id, next))
                      } else {
                        event.currentTarget.textContent = priority.text
                      }
                    }}
                  >
                    {priority.text}
                  </span>
                  <span className="sky-wplan-tools">
                    <button
                      type="button"
                      aria-label={`Remove “${priority.text}”`}
                      title="Remove"
                      disabled={locked}
                      onClick={() => flow.change((state) => removePriority(state, priority.id))}
                    >
                      <Cross />
                    </button>
                  </span>
                </span>
                <span className="sky-wplan-why">
                  <b>{originWords(priority, stackFrom)}.</b> {priority.why}
                </span>
              </span>
            </li>
          )
        })}
      </ol>
      <PlanAddRow
        label="Add a priority"
        disabled={locked}
        onAdd={(text) => flow.change((state) => addPriority(state, text))}
      />
      {leftOut.length > 0 && (
        <details className="sky-mi-background">
          <summary>
            Sky left out {leftOut.length}
            {last ? ` from ${last}` : ''}
          </summary>
          <div className="sky-wplan-fold">
            {leftOut.map((line) => (
              <div className="sky-wplan-out" key={line.id}>
                <span>
                  {line.text}
                  <button
                    type="button"
                    className="sky-mv"
                    aria-label={`Put “${line.text}” back`}
                    disabled={locked}
                    onClick={() => flow.change((state) => restorePriority(state, line.id))}
                  >
                    Put back
                  </button>
                </span>
                {line.why && <span className="sky-wplan-why">{line.why}</span>}
              </div>
            ))}
          </div>
        </details>
      )}
    </>
  )
}
