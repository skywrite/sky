import '../day/dayMostImportant.css'
import './PlanDialog.css'
import { Button, Drawer, Modal } from '@mantine/core'
import { useMediaQuery } from '@mantine/hooks'
import { useEffect, useRef, useState } from 'react'
import type { EditorHandle } from '../editor/wysiwyg/mod.ts'
import { fileHref } from '../explorer/explorer.tsx'
import { useDialogTitle } from '../lib/useDialogTitle.ts'
import { rangeLabel } from './dates.ts'
import { PlanActivity } from './PlanActivity.tsx'
import { choicesKey, PLAN_STEPS, type PlanStep, started } from './planFlow.ts'
import { PlanGoals } from './PlanGoals.tsx'
import { PlanPriorities } from './PlanPriorities.tsx'
import { PlanReview } from './PlanReview.tsx'
import { type PlanFlow, usePlanFlow } from './usePlanFlow.ts'
import type { WeekData } from './week.tsx'

/** The dialog's name for the week: this one, the next, or one further out by its number. */
function weekName(week: WeekData): string {
  if (week.current) return 'this week'
  return week.previous === week.thisWeek ? 'next week' : `week ${week.number}`
}

/** The steps by name, with the way back to any step already passed. */
function StepPath({ flow, locked, onMove }: { flow: PlanFlow; locked: boolean; onMove: (step: PlanStep) => void }) {
  const { state } = flow
  const at = PLAN_STEPS.findIndex(({ step }) => step === state.step)
  const reviewed = state.plan !== null && state.planFor === choicesKey(state)
  return (
    <nav className="sky-wplan-path" aria-label="Planning steps">
      {PLAN_STEPS.map(({ step, label }, index) => (
        <button
          type="button"
          key={step}
          aria-current={state.ready && index === at ? 'step' : undefined}
          disabled={locked || !state.ready || (index > at && !(step === 'review' && reviewed))}
          onClick={() => onMove(step)}
        >
          {label}
        </button>
      ))}
    </nav>
  )
}

/**
 * Planning a week from its page. Sky reads the notebook and proposes the week; the person
 * confirms the order of what matters, ticks the goals that stay, and reads the plan before it is
 * saved. The draft is the browser's until then, so the dialog can be closed and picked up again.
 */
export function PlanDialog({
  week,
  onSaved,
}: {
  week: WeekData
  /** The plan was written: the week as it reads now */
  onSaved: (view: WeekData) => void
}) {
  const mobile = useMediaQuery('(max-width: 900px)')
  const [opened, setOpened] = useState(false)
  /** A row is being dragged or edited: Escape belongs to it instead of closing the dialog. */
  const [sorting, setSorting] = useState(false)
  const [editing, setEditing] = useState(false)
  const flow = usePlanFlow(week.id, (view) => {
    setOpened(false)
    onSaved(view)
  })
  const { state, busy, error, failed, existing } = flow
  const scroll = useRef<HTMLDivElement>(null)
  const editor = useRef<EditorHandle | null>(null)
  /** The editor reports typing a moment late, so the review's words are read from it before it is left. */
  const keep = () => {
    const body = editor.current?.content()
    if (body !== undefined) flow.setBody(body)
  }
  const move = (to: PlanStep) => {
    keep()
    flow.go(to)
  }
  const name = weekName(week)
  const title = `Plan ${name}`
  const working = busy?.action === 'propose' || busy?.action === 'rethink' || busy?.action === 'compose'
  const locked = Boolean(busy)
  const step: PlanStep = state.step
  const stepTitle = !state.ready
    ? 'Sky is reading'
    : (PLAN_STEPS.find((entry) => entry.step === step)?.label ?? 'Priorities')
  useDialogTitle(opened ? `sky · Week ${week.id} · Plan · ${stepTitle}` : null)
  useEffect(() => {
    if (scroll.current) scroll.current.scrollTop = 0
  }, [step, working, state.ready])

  const open = () => {
    setOpened(true)
    flow.open()
  }
  const close = () => {
    keep()
    setOpened(false)
  }
  const picked = state.goals.filter((goal) => goal.picked).length
  const question = week.current
    ? 'What do you want done by Sunday?'
    : `What do you want done ${name === 'next week' ? name : `in ${name}`}?`

  const body = (
    <div className="sky-mi-composer sky-wplan">
      <div ref={scroll} className="sky-mi-scroll">
        <div className="sky-wplan-top">
          <p className="sky-mi-date">{rangeLabel(week.start, week.end)}</p>
          <StepPath flow={flow} locked={locked} onMove={move} />
        </div>
        {working && busy && <PlanActivity work={busy} />}
        {!working && state.ready && step === 'priorities' && (
          <PlanPriorities flow={flow} locked={locked} onSorting={setSorting} onEditing={setEditing} />
        )}
        {!working && state.ready && step === 'goals' && (
          <PlanGoals flow={flow} locked={locked} question={question} onSorting={setSorting} onEditing={setEditing} />
        )}
        {!working && state.ready && step === 'review' && <PlanReview flow={flow} locked={locked} editor={editor} />}
        {error && (
          <div role="alert" className="sky-mi-error">
            {error}
            {existing ? (
              <p>
                <a href={fileHref(existing)}>Open the plan</a> to read or change it.
              </p>
            ) : (
              <p>
                Your choices are kept here. Try again, or check <a href="/settings/ai/models">AI settings</a> if Sky is
                unavailable.
              </p>
            )}
          </div>
        )}
      </div>
      <footer className="sky-dialog-footer sky-mi-footer">
        {state.ready && !working && step === 'priorities' && started(state) && (
          <Button className="sky-wplan-over" variant="secondary" disabled={locked} onClick={flow.startOver}>
            Start over
          </Button>
        )}
        {state.ready && !working && step === 'goals' && (
          <span className="sky-wplan-tally">
            {picked} of {state.goals.length} picked
          </span>
        )}
        {state.ready && !working && step === 'review' && (
          <span className="sky-wplan-tally">After you save, the plan is yours to edit.</span>
        )}
        <div className="sky-mi-actions">
          {existing && <Button onClick={close}>Close</Button>}
          {!existing && !state.ready && (
            <>
              <Button onClick={flow.withoutSky}>Plan without Sky</Button>
              {busy ? (
                <Button
                  onClick={() => {
                    flow.cancel()
                    close()
                  }}
                >
                  Cancel
                </Button>
              ) : (
                <Button variant="primary" onClick={flow.propose}>
                  Try again
                </Button>
              )}
            </>
          )}
          {!existing && state.ready && working && <Button onClick={flow.cancel}>Back</Button>}
          {!existing && state.ready && !working && step === 'priorities' && (
            <Button variant="primary" disabled={locked} onClick={() => flow.go('goals')}>
              Continue
            </Button>
          )}
          {!existing && state.ready && !working && step === 'goals' && (
            <>
              <Button disabled={locked} onClick={() => flow.go('priorities')}>
                Back
              </Button>
              {failed === 'compose' && <Button onClick={flow.writeWithoutSky}>Continue without Sky</Button>}
              <Button variant="primary" disabled={locked || !picked} onClick={flow.review}>
                {failed === 'compose' ? 'Try again' : 'Continue'}
              </Button>
            </>
          )}
          {!existing && state.ready && !working && step === 'review' && (
            <>
              <Button disabled={locked} onClick={() => move('goals')}>
                Back
              </Button>
              <Button
                variant="primary"
                loading={busy?.action === 'save'}
                disabled={locked || !state.plan?.body.trim()}
                onClick={() => flow.save(editor.current?.content())}
              >
                {failed === 'save' ? 'Retry saving' : 'Save plan'}
              </Button>
            </>
          )}
        </div>
      </footer>
    </div>
  )

  return (
    <>
      <div className="sky-wplan-invite">
        <p>
          {week.plan
            ? 'Sky proposes a plan around these from last week, your goals, and what is waiting. You choose what stays.'
            : `No plan for ${name} yet. Sky proposes one from last week, your goals, and what is waiting. You choose what stays.`}
        </p>
        <Button variant="primary" onClick={open}>
          {started(state) ? 'Continue planning' : title}
        </Button>
      </div>
      {mobile ? (
        <Drawer
          opened={opened}
          onClose={close}
          title={title}
          closeButtonProps={{ 'aria-label': 'Close' }}
          position="bottom"
          size="92%"
          closeOnEscape={!sorting && !editing}
          className="sky-wplan-modal"
          padding={0}
          classNames={{ content: 'sky-mi-dialog', body: 'sky-mi-dialog-body' }}
        >
          {body}
        </Drawer>
      ) : (
        <Modal
          opened={opened}
          onClose={close}
          title={title}
          closeButtonProps={{ 'aria-label': 'Close' }}
          centered
          size={680}
          closeOnEscape={!sorting && !editing}
          className="sky-mi-modal sky-wplan-modal"
          padding={0}
          classNames={{ content: 'sky-mi-dialog', body: 'sky-mi-dialog-body' }}
        >
          {body}
        </Modal>
      )}
    </>
  )
}
