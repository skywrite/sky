import { Button, Textarea } from '@mantine/core'
import { type CSSProperties, useCallback, useEffect, useState } from 'react'
import { PLAN_CATEGORIES, type PlanCategory } from '#lib/weekPlan/types.ts'
import { Cross, Tick } from '../day/day.tsx'
import { Grip } from './Grip.tsx'
import { PlanAddRow } from './PlanAddRow.tsx'
import { addGoal, type GoalLine, moveGoal, removeGoal, renameGoal, toggleGoal } from './planFlow.ts'
import { useDragSort } from './useDragSort.ts'
import { useEntrance } from './useEntrance.ts'
import type { PlanFlow } from './usePlanFlow.ts'

/** One category's goals, sortable within that category and editable in place. */
function GoalGroup({
  category,
  items,
  orderOffset,
  entering,
  flow,
  locked,
  blocked,
  onSorting,
  onEditing,
}: {
  category: PlanCategory
  items: GoalLine[]
  orderOffset: number
  entering: boolean
  flow: PlanFlow
  locked: boolean
  /** Another category is mid-drag */
  blocked: boolean
  onSorting: (category: PlanCategory, sorting: boolean) => void
  onEditing: (editing: boolean) => void
}) {
  const sortable = items.length > 1
  const sort = useDragSort(
    items.map((goal) => goal.id),
    (id, to) => flow.change((state) => moveGoal(state, id, to)),
    { disabled: locked || !sortable || blocked, scroller: '.sky-mi-scroll' },
  )
  const active = sort.lifted !== null
  useEffect(() => {
    onSorting(category, active)
    return () => onSorting(category, false)
  }, [category, active, onSorting])

  return (
    <section className="sky-wplan-group" aria-label={`${category} goals`}>
      <div className="sky-igroup">{category}</div>
      {items.length > 0 && (
        <ul className="sky-wplan-list sky-wplan-goals" data-entering={entering || undefined} {...sort.list}>
          {items.map((goal, index) => {
            const row = sort.row(goal.id)
            return (
              <li
                className="sky-wplan-row sky-wplan-goal"
                data-picked={goal.picked}
                key={goal.id}
                {...row}
                style={{ ...row.style, '--sky-wplan-order': orderOffset + index } as CSSProperties}
              >
                <span className="sky-wplan-goal-lead">
                  <label className="sky-wplan-check">
                    <input
                      type="checkbox"
                      aria-label={goal.text}
                      checked={goal.picked}
                      disabled={locked}
                      onChange={() => flow.change((state) => toggleGoal(state, goal.id))}
                    />
                    <span className="sky-wplan-box" aria-hidden="true">
                      <Tick />
                    </span>
                  </label>
                  {sortable && (
                    <button
                      type="button"
                      className="sky-wplan-grip sky-wplan-goal-grip"
                      aria-label={`Reorder “${goal.text}”`}
                      title="Drag to reorder. Use Up and Down arrow keys when focused."
                      disabled={locked}
                      {...sort.grip(goal.id)}
                    >
                      <Grip />
                    </button>
                  )}
                </span>
                <span className="sky-wplan-copy" {...sort.body(goal.id)}>
                  <span>
                    <span
                      className="sky-wplan-text"
                      role="textbox"
                      aria-label={`${category} goal ${index + 1}`}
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
                          event.currentTarget.textContent = goal.text
                          event.currentTarget.blur()
                        }
                      }}
                      onBlur={(event) => {
                        onEditing(false)
                        const next = (event.currentTarget.textContent ?? '').replace(/\s+/g, ' ').trim()
                        if (next && next !== goal.text) {
                          event.currentTarget.textContent = next
                          flow.change((state) => renameGoal(state, goal.id, next))
                        } else {
                          event.currentTarget.textContent = goal.text
                        }
                      }}
                    >
                      {goal.text}
                    </span>
                    {goal.own && (
                      <span className="sky-wplan-tools">
                        <button
                          type="button"
                          aria-label={`Remove “${goal.text}”`}
                          title="Remove"
                          disabled={locked}
                          onClick={() => flow.change((state) => removeGoal(state, goal.id))}
                        >
                          <Cross />
                        </button>
                      </span>
                    )}
                  </span>
                  {(goal.own || goal.stamp || goal.why) && (
                    <span className="sky-wplan-why">
                      {goal.own ? (
                        <b>Yours.</b>
                      ) : (
                        <>
                          {goal.stamp && <b>{goal.stamp}.</b>} {goal.why}
                        </>
                      )}
                    </span>
                  )}
                </span>
              </li>
            )
          })}
        </ul>
      )}
      <PlanAddRow
        label={`Add your own ${category.toLowerCase()} goal`}
        placeholder="Add your own"
        disabled={locked}
        onAdd={(text) => flow.change((state) => addGoal(state, category, text))}
      />
    </section>
  )
}

/** Step two: what the week should hold. Sky's picks come ticked; the person ticks, edits, reorders, and adds their own. */
export function PlanGoals({
  flow,
  locked,
  question,
  onSorting,
  onEditing,
}: {
  flow: PlanFlow
  locked: boolean
  /** The step's question, worded for the week being planned */
  question: string
  /** A row is in hand, or no longer: while one is, Escape belongs to the drag */
  onSorting: (sorting: boolean) => void
  /** A line is being typed over: while it is, Escape cancels the edit instead of closing the dialog */
  onEditing: (editing: boolean) => void
}) {
  const { goals, direction, rethought, read } = flow.state
  const proposed = goals.some((goal) => !goal.own)
  const entering = useEntrance()
  const [sorting, setSorting] = useState<PlanCategory | null>(null)
  const handleSorting = useCallback((category: PlanCategory, active: boolean) => {
    setSorting((current) => (active ? category : current === category ? null : current))
  }, [])
  useEffect(() => {
    onSorting(sorting !== null)
    return () => onSorting(false)
  }, [sorting, onSorting])
  useEffect(() => () => onEditing(false), [onEditing])

  let offset = 0
  const groups = PLAN_CATEGORIES.map((category) => {
    const items = goals.filter((goal) => goal.category === category)
    const orderOffset = offset
    offset += items.length
    return { category, items, orderOffset }
  })

  return (
    <>
      <div className="sky-wplan-ask">
        <h2>{question}</h2>
        <p>
          {proposed
            ? 'Sky ticked what it would keep. Click any line to edit it, drag to reorder, or add what is missing.'
            : 'Add what you want done, one line each. Click any line to edit it, or drag to reorder.'}
        </p>
      </div>
      {rethought && <p className="sky-wplan-rethought">Sky reread the week with your direction: “{rethought}”</p>}
      {groups.map(({ category, items, orderOffset }) => (
        <GoalGroup
          key={category}
          category={category}
          items={items}
          orderOffset={orderOffset}
          entering={entering}
          flow={flow}
          locked={locked}
          blocked={sorting !== null && sorting !== category}
          onSorting={handleSorting}
          onEditing={onEditing}
        />
      ))}
      <details className="sky-mi-direction">
        <summary>Give Sky some direction</summary>
        <div className="sky-wplan-fold">
          <Textarea
            aria-label="Direction for the week"
            placeholder="Anything that shapes the week? Travel, a deadline, something to keep light."
            autosize
            minRows={2}
            maxRows={6}
            maxLength={4000}
            value={direction}
            disabled={locked}
            onChange={(event) => {
              const text = event.currentTarget.value
              flow.change((state) => ({ ...state, direction: text }))
            }}
          />
          <Button disabled={locked || !direction.trim()} onClick={flow.rethink}>
            Rethink the week
          </Button>
        </div>
      </details>
      {read.length > 0 && (
        <details className="sky-mi-background">
          <summary>What Sky read</summary>
          <div className="sky-wplan-fold">
            <ul className="sky-wplan-read">
              {read.map((line) => (
                <li key={line}>{line}</li>
              ))}
            </ul>
          </div>
        </details>
      )}
    </>
  )
}
