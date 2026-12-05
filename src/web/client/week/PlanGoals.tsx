import { Button, Textarea } from '@mantine/core'
import type { CSSProperties } from 'react'
import { PLAN_CATEGORIES } from '#lib/weekPlan/types.ts'
import { Cross, Tick } from '../day/day.tsx'
import { PlanAddRow } from './PlanAddRow.tsx'
import { addGoal, removeGoal, toggleGoal } from './planFlow.ts'
import { useEntrance } from './useEntrance.ts'
import type { PlanFlow } from './usePlanFlow.ts'

/** Step two: what the week should hold. Sky's picks come ticked; the person unticks, ticks, and adds their own. */
export function PlanGoals({
  flow,
  locked,
  question,
}: {
  flow: PlanFlow
  locked: boolean
  /** The step's question, worded for the week being planned */
  question: string
}) {
  const { goals, direction, rethought, read } = flow.state
  const proposed = goals.some((goal) => !goal.own)
  const entering = useEntrance()
  let order = 0
  return (
    <>
      <div className="sky-wplan-ask">
        <h2>{question}</h2>
        <p>
          {proposed
            ? 'Sky ticked what it would keep. Untick what does not belong, and add what is missing.'
            : 'Add what you want done, one line each. Sky tidies the wording when it writes the plan.'}
        </p>
      </div>
      {rethought && <p className="sky-wplan-rethought">Sky reread the week with your direction: “{rethought}”</p>}
      {PLAN_CATEGORIES.map((category) => (
        <section
          className="sky-wplan-group"
          key={category}
          aria-label={`${category} goals`}
          data-entering={entering || undefined}
        >
          <div className="sky-igroup">{category}</div>
          {goals
            .filter((goal) => goal.category === category)
            .map((goal) => (
              <label
                className="sky-wplan-row sky-wplan-goal"
                data-picked={goal.picked}
                key={goal.id}
                style={{ '--sky-wplan-order': order++ } as CSSProperties}
              >
                <input
                  type="checkbox"
                  checked={goal.picked}
                  disabled={locked}
                  onChange={() => flow.change((state) => toggleGoal(state, goal.id))}
                />
                <span className="sky-wplan-box" aria-hidden="true">
                  <Tick />
                </span>
                <span className="sky-wplan-copy">
                  <span>
                    <span className="sky-wplan-text">{goal.text}</span>
                    {goal.own && (
                      <span className="sky-wplan-tools">
                        <button
                          type="button"
                          aria-label={`Remove “${goal.text}”`}
                          title="Remove"
                          disabled={locked}
                          onClick={(event) => {
                            event.preventDefault()
                            flow.change((state) => removeGoal(state, goal.id))
                          }}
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
              </label>
            ))}
          <PlanAddRow
            label={`Add your own ${category.toLowerCase()} goal`}
            placeholder="Add your own"
            disabled={locked}
            onAdd={(text) => flow.change((state) => addGoal(state, category, text))}
          />
        </section>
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
