import { Button } from '@mantine/core'
import { useEffect, useEffectEvent, useState } from 'react'
import type { DecidedAnswers, DecidingAnswers, WizardAnswers } from '#lib/decisionWizard/answers.ts'
import { enterStep, wizardFlow } from '#lib/decisionWizard/flow.ts'
import { selected, type Inquiry } from '#lib/decisionWizard/guidance.ts'
import { suggestedAssumptions } from '#lib/decisionWizard/overview.ts'
import type { DecidingPlan } from '#lib/decisionWizard/plan.ts'
import { pathOf, STAGES } from '#lib/decisionWizard/screens.ts'
import type { WizardSaved, WizardSummary } from '#lib/decisionWizard/session.ts'
import { niceDate } from '../dates.ts'
import { FutureLink } from '../FutureLink.tsx'
import { decisionHref, wizardHref } from '../routes.ts'
import { DecidedStep } from './DecidedStep.tsx'
import type { DecidingStepProps } from './DecidingStep.tsx'
import { DecisionOverview } from './DecisionOverview.tsx'
import { Elapsed } from './Elapsed.tsx'
import { GuidedStep } from './GuidedStep.tsx'
import { Rail } from './Rail.tsx'
import { talkItThrough } from './talk.ts'
import { Thinking } from './Thinking.tsx'
import { useRun } from './useRun.ts'
import { useWizardKeys } from './useWizardKeys.ts'
import './Wizard.css'
import './GuidedStep.css'

const listed = (days: string[], today: string): string => days.map((day) => niceDate(day, today)).join(' and ')
const scrollToQuestion = () => document.querySelector('.sky-future .sky-scroll')?.scrollTo(0, 0)

function OverviewLinks({ plan, answers }: { plan: DecidingPlan; answers: DecidingAnswers }) {
  const options = selected(plan, answers).length
  const assumptions = plan.guide!.questions.length + suggestedAssumptions(plan, answers).length
  const jump = (id: string) => {
    const section = document.getElementById(id)
    section?.focus({ preventScroll: true })
    section?.scrollIntoView({ block: 'start' })
  }
  return (
    <nav className="sky-overview-links" aria-label="Decision sections">
      <button className="sky-wizard-link" onClick={() => jump('decision-options')}>
        {options} options
      </button>
      <button className="sky-wizard-link" onClick={() => jump('decision-assumptions')}>
        {assumptions} {assumptions === 1 ? 'assumption' : 'assumptions'}
      </button>
    </nav>
  )
}

/** What the person sees once the decision is in the notebook, and what happens next. */
function Saved({ saved, today, navigate }: { saved: WizardSaved; today: string; navigate: (to: string) => void }) {
  return (
    <section className="sky-wizard-q sky-wizard-start">
      <h2>{saved.open ? 'Saved as open' : 'Saved'}</h2>
      <p className="sky-wizard-lede">
        {saved.open
          ? 'It is on your Decisions list under To Decide, with everything you have worked through. Pick it up there when you are ready to make the call.'
          : `It is on your Decisions list under ${saved.inForce ? 'In Force' : 'Decided'}, dated ${saved.when ? niceDate(saved.when, today) : 'today'}.`}
      </p>
      <div className="sky-wizard-read">
        <h3>What happens next</h3>
        {saved.open ? (
          <p>
            {saved.todos.length
              ? `Added to today’s to-dos: ${saved.todos.join('; ')}.`
              : 'Nothing was added to your to-dos.'}{' '}
            Sky keeps the decision in view in every chat until you make it.
          </p>
        ) : (
          <>
            {saved.todos.length > 0 && (
              <p>
                Added to today’s to-dos: {saved.todos.map((todo) => todo.replace(/[.!]$/, '')).join('; ')}. Checking it
                off marks the decision as actioned.
              </p>
            )}
            {saved.look.length ? (
              <p>
                A to-do to look back appears on your day page on {listed(saved.look, today)}. It asks whether it went
                the way you expected.
              </p>
            ) : (
              <p>No day was set to look back on it.</p>
            )}
          </>
        )}
      </div>
      {saved.warnings.map((warning) => (
        <p key={warning} className="sky-wizard-flag" role="alert">
          {warning}
        </p>
      ))}
      <div className="sky-wizard-actions">
        <Button onClick={() => navigate(wizardHref())}>Add another</Button>
        <Button variant="primary" onClick={() => navigate('/future/decisions')}>
          See your decisions
        </Button>
      </div>
    </section>
  )
}

/**
 * Guided drafts share one overview between visits. Only a check requested in this tab opens its editor automatically.
 */
export function Wizard({
  id,
  assumption,
  latest,
  today,
  navigate,
  onTitle,
  onChanged,
}: {
  id: string
  assumption?: number
  latest?: WizardSummary
  today: string
  navigate: (to: string) => void
  /** The page's tab title follows the run: thinking, then the decision's wording */
  onTitle: (title: string) => void
  /** The notebook or the list of runs changed: the lists behind this page should be read again */
  onChanged: () => Promise<void>
}) {
  const {
    run,
    unsaved,
    error,
    act,
    edit,
    flush,
    save,
    discard,
    problem,
    setProblem,
    conflict,
    refresh,
    refreshIfIdle,
  } = useRun(id)
  const [saved, setSaved] = useState<WizardSaved | null>(null)
  const [busy, setBusy] = useState(false)
  const [inspect, setInspect] = useState<number | undefined>(assumption)
  const [reload, setReload] = useState(0)
  const plan = run?.status === 'ready' ? run.plan : null
  const adding = Boolean(run?.adding && !run.adding.error)
  const working = !!run?.work
  const guide = plan?.kind === 'deciding' ? plan.guide : undefined
  const answers = run?.answers ?? {}
  const flow =
    plan &&
    wizardFlow(plan, answers, inspect !== undefined && inspect === assumption ? 'overview' : (run?.step ?? null))
  const screen = flow?.screen
  const overview = screen?.id === 'overview' && !working
  const refreshEvidence = useEffectEvent(() => {
    if (!busy && !working && !saved && run && latest?.reviewAt !== undefined && latest.revision > run.revision)
      refreshIfIdle()
  })
  useEffect(() => {
    refreshEvidence()
  }, [latest?.reviewAt, latest?.revision])
  useEffect(() => {
    if (conflict || problem) scrollToQuestion()
  }, [conflict, problem])

  // The decision keeps the person's own words until they choose a wording. Sky's suggestion is an offer, not a rename.
  const worded =
    plan?.kind === 'deciding'
      ? plan.frames[(answers as DecidingAnswers).frame ?? -1]?.title
      : plan?.kind === 'decided'
        ? (answers as DecidedAnswers).wording
        : undefined
  const title = saved ? saved.title : (worded ?? run?.statement ?? 'Add a decision')
  const thinking = run?.status === 'thinking'
  useEffect(() => {
    onTitle(
      saved
        ? `Saved: ${title}`
        : thinking
          ? `Thinking… ${title}`
          : working
            ? `${run?.work?.kind === 'frontier' ? 'Frontier' : 'Investigating'} · ${title}`
            : title,
    )
  }, [onTitle, saved, thinking, working, run?.work?.kind, title])

  const set = (patch: Partial<DecidingAnswers> | Partial<DecidedAnswers>) => {
    if (busy || working || adding || conflict || !screen) return
    edit({ ...answers, ...patch } as WizardAnswers, screen.id)
  }
  const guarded = async (work: () => Promise<void>) => {
    if (busy || conflict) return
    setBusy(true)
    setProblem('')
    try {
      await work()
    } catch (failure) {
      setProblem((failure as Error).message)
    } finally {
      setBusy(false)
    }
  }
  // Keep a typed option or wording in its own editor if either request fails.
  const submitText = async (action: 'add' | 'reword', fields: object) => {
    if (!screen || busy || conflict) throw new Error('Wait for Sky to finish the current step.')
    setBusy(true)
    try {
      await flush(screen.id)
      await act(action, fields)
    } finally {
      setBusy(false)
    }
  }
  const go = (to: string, kind: 'move' | 'seal' = 'move') => {
    if (!plan || working || adding) return
    void guarded(async () => {
      setInspect(undefined)
      await act('progress', { ...enterStep(plan, answers, { kind, to }), now: kind === 'seal' })
      scrollToQuestion()
    })
  }
  const followUp = (kind: 'todo' | 'reviewed', at: number) =>
    void guarded(async () => {
      if (!screen || adding || working) return
      await flush(screen.id)
      await act('follow-up', { kind, at })
      await onChanged()
    })
  const work = (job: { kind: 'investigate' | 'frontier' | 'manual' | 'recheck'; inquiry?: Inquiry; at?: number }) =>
    void guarded(async () => {
      if (adding) return
      if (!working && screen) await flush(screen.id)
      setInspect(job.kind === 'recheck' ? job.at : job.kind === 'frontier' ? undefined : guide?.questions.length)
      await act('work', job)
      scrollToQuestion()
    })
  const later = () =>
    void guarded(async () => {
      if (!working && !adding && screen) await flush(screen.id)
      await onChanged()
      navigate('/future/decisions')
    })
  const next = () => {
    if (!flow?.ready || busy || adding || working || saved || conflict) return
    const action = flow.primary
    switch (action.kind) {
      case 'move':
      case 'seal':
        return go(action.to, action.kind)
      case 'investigate':
      case 'frontier':
        return work({ kind: action.kind })
      case 'save':
      case 'open': {
        const kind = action.kind
        void guarded(async () => {
          await flush(flow.screen.id)
          const result = await save(kind)
          setSaved(result)
          await onChanged()
          if (guide && !result.warnings.length) navigate(decisionHref(result.name))
        })
      }
    }
  }
  useWizardKeys(next, !overview && !working)

  const reloadLatest = async () => {
    if (busy) return
    setBusy(true)
    try {
      if (await refresh()) {
        setInspect(undefined)
        setReload((n) => n + 1)
      }
    } finally {
      setBusy(false)
    }
  }
  const recovery = conflict && (
    <div role="alert" className="sky-wizard-flag">
      <strong>
        {conflict === 'gone'
          ? 'This decision was saved or discarded elsewhere.'
          : 'This decision changed in another tab.'}
      </strong>
      <p>Your edits here weren’t saved. You can still copy them from this page.</p>
      <div className="sky-guide-row">
        {conflict === 'changed' ? (
          <>
            <a className="sky-wizard-link" href={wizardHref(id)} target="_blank" rel="noopener noreferrer">
              Open latest in a new tab
            </a>
            <Button loading={busy} onClick={() => void reloadLatest()}>
              Discard my edits and reload
            </Button>
          </>
        ) : (
          <a className="sky-wizard-link" href="/future/decisions" target="_blank" rel="noopener noreferrer">
            Open Decisions in a new tab
          </a>
        )}
      </div>
      {error && <p>{error}</p>}
    </div>
  )
  const crumbs = (
    <nav className="sky-future-crumbs" aria-label="Breadcrumb">
      <FutureLink to="/future" navigate={navigate}>
        Future
      </FutureLink>
      <span aria-hidden="true">›</span>
      <FutureLink to="/future/decisions" navigate={navigate}>
        Decisions
      </FutureLink>
    </nav>
  )
  if (saved)
    return (
      <div className="sky-wizard">
        {crumbs}
        <h1>{title}</h1>
        <Saved saved={saved} today={today} navigate={navigate} />
      </div>
    )
  if (!run)
    return (
      <div className="sky-wizard">
        {crumbs}
        <h1>Add a decision</h1>
        {error ? (
          <div className="sky-future-empty">
            <h2>This decision isn’t being worked through</h2>
            <p>{error}</p>
            <Button variant="primary" onClick={() => navigate('/future/decisions')}>
              See your decisions
            </Button>
          </div>
        ) : (
          <p className="sky-future-hint" role="status">
            Loading…
          </p>
        )}
      </div>
    )
  if (!plan || !screen || !flow)
    return (
      <div className="sky-wizard">
        {crumbs}
        <h1>{title}</h1>
        <section className="sky-wizard-q sky-wizard-start">
          {recovery}
          {!conflict && (
            <Thinking
              run={run}
              onRetry={() => void guarded(() => act('retry'))}
              onDiscard={() =>
                void guarded(async () => {
                  await discard()
                  await onChanged()
                  navigate('/future/decisions')
                })
              }
            />
          )}
          {thinking && error && <p role="alert">Sky couldn’t refresh progress. {error} Trying again…</p>}
          {!conflict && problem && (
            <p className="sky-wizard-flag" role="alert">
              {problem}
            </p>
          )}
        </section>
      </div>
    )

  const deciding: Omit<DecidingStepProps, 'plan'> = {
    screen: screen.id,
    answers: answers as DecidingAnswers,
    set,
    today,
    adding: run.adding,
    onAdd: (kind, text, call) =>
      submitText('add', { kind, text, ...(call ? { call: true, because: call.because } : {}) }),
    onDropAddition: () => void guarded(() => act('drop')),
    onRetryAddition: () =>
      void guarded(async () => {
        const held = run.adding
        if (!held) return
        const { kind, text, call, because } = held
        await act('add', { kind, text, ...(call ? { call: true, because: because ?? '' } : {}) })
      }),
    onReword: (text) => submitText('reword', { text }),
  }
  const stages = STAGES[pathOf(plan, answers)]
  const wide = !!guide || screen.id === 'call' || screen.id === 'record'
  const talk = () => {
    if (busy || conflict) return
    talkItThrough(id, title, wizardHref(id), !working && !adding ? () => flush(screen.id) : undefined).catch(
      (failure: Error) => setProblem(failure.message),
    )
  }
  return (
    <div
      className="sky-wizard"
      data-view="steps"
      data-guided={!!guide || undefined}
      data-overview={overview || undefined}
    >
      {crumbs}
      <div className="sky-wizard-head">
        <h1>{title}</h1>
        {!conflict && (
          <div className="sky-wizard-head-actions">
            <Button
              disabled={busy || !!conflict}
              onClick={(event) => {
                // Focus goes back to the page, so Enter still continues the wizard and does not open the chat again.
                event.currentTarget.blur()
                talk()
              }}
            >
              Talk it through
            </Button>
            <Button disabled={busy || !!conflict} onClick={later}>
              Finish later
            </Button>
          </div>
        )}
      </div>
      {recovery}
      {!conflict && problem && (
        <div className="sky-wizard-flag" role="alert">
          {unsaved && <strong>Sky couldn’t save your last edit. Your draft is still here.</strong>}
          <p>{problem}</p>
          {unsaved && (
            <Button disabled={busy} onClick={() => void guarded(() => flush(screen.id))}>
              Retry save
            </Button>
          )}
        </div>
      )}
      {run.open && plan.kind === 'deciding' && !guide && (
        <p className="sky-wizard-filed">In your notebook as an open decision. Sky updates it at each step.</p>
      )}
      {guide && (
        <div className="sky-guide-status">
          <span className="sky-future-state" data-state="open">
            Open
          </span>
          {(answers as DecidingAnswers).by && <span>Decide by {(answers as DecidingAnswers).by}</span>}
          {(answers as DecidingAnswers).sealed && <span>First instinct sealed</span>}
          {overview && plan.kind === 'deciding' && <OverviewLinks plan={plan} answers={answers as DecidingAnswers} />}
          {overview ? (
            <button className="sky-wizard-link" onClick={() => go('frame')} disabled={busy || adding || !!conflict}>
              Edit question
            </button>
          ) : screen.stage > 1 && !working ? (
            <button className="sky-wizard-link" onClick={() => go('overview')} disabled={busy || adding || !!conflict}>
              Decision overview
            </button>
          ) : (
            <span>{stages[screen.stage]}</span>
          )}
        </div>
      )}
      {!guide && (
        <>
          <ol className="sky-wizard-path" aria-label="Where you are">
            {stages.map((stage, n) => (
              <li
                key={stage}
                data-state={n < screen.stage ? 'done' : n === screen.stage ? 'now' : undefined}
                aria-current={n === screen.stage ? 'step' : undefined}
              >
                {stage}
              </li>
            ))}
          </ol>
          <p className="sky-wizard-where">
            <b>{stages[screen.stage]}</b>, step {screen.stage + 1} of {stages.length}
          </p>
        </>
      )}
      <div className="sky-wizard-cols" data-wide={wide}>
        <fieldset
          key={reload}
          disabled={!!conflict || busy || (overview && adding)}
          className="sky-wizard-q sky-wizard-fields"
          aria-label={stages[screen.stage]}
        >
          {run.work ? (
            <div className="sky-guide-wait">
              <div className="sky-guide-label">{run.work.kind === 'frontier' ? 'Frontier' : 'Investigating'}</div>
              {run.work.error ? (
                <>
                  <h2>Your answers are saved</h2>
                  <p role="alert" className="sky-wizard-flag">
                    {run.work.error}
                  </p>
                  <div className="sky-guide-row">
                    <Button
                      variant="primary"
                      disabled={busy}
                      onClick={() => work({ kind: run.work!.kind, inquiry: run.work!.inquiry, at: run.work!.at })}
                    >
                      Try again
                    </Button>
                    {run.work.inquiry && (
                      <Button onClick={() => work({ kind: 'manual', inquiry: run.work!.inquiry })}>
                        Use my evidence
                      </Button>
                    )}
                    <Button onClick={() => void guarded(() => act('dismiss'))}>Back to decision</Button>
                  </div>
                </>
              ) : (
                <>
                  <h2 role="status">
                    {run.work.kind === 'frontier'
                      ? 'Sky is weighing the remaining options'
                      : 'Sky is checking the evidence'}
                  </h2>
                  <p className="sky-wizard-lede">
                    {run.work.kind === 'frontier'
                      ? 'Frontier has your goals, tradeoffs and evidence. Your first instinct and provisional pick stay private.'
                      : run.work.kind === 'recheck'
                        ? 'Sky is looking for new evidence about this assumption in project documents and recent activity.'
                        : 'Sky is checking project documents and recent activity for a question that could change your decision.'}
                  </p>
                  <Elapsed compact key={run.work.since} elapsedMs={run.elapsedMs} />
                  <p className="sky-wizard-note">You can leave this page. Pick up here later from Decisions.</p>
                </>
              )}
              {error && <p role="alert">{error} Trying again…</p>}
            </div>
          ) : (
            <>
              {plan.kind === 'deciding' ? (
                overview ? (
                  <DecisionOverview
                    {...deciding}
                    plan={plan}
                    inspect={inspect}
                    followUp={followUp}
                    recheck={(at) => work({ kind: 'recheck', at })}
                    go={go}
                    ask={(inquiry, manual) => work({ kind: manual ? 'manual' : 'investigate', inquiry })}
                  />
                ) : (
                  <GuidedStep key={screen.id} {...deciding} plan={plan} go={go} />
                )
              ) : (
                <DecidedStep
                  screen={screen.id}
                  plan={plan}
                  answers={answers as DecidedAnswers}
                  set={set}
                  today={today}
                />
              )}
              {adding && <Elapsed compact key={run.adding?.since} elapsedMs={run.elapsedMs} />}
              {!conflict && !overview && (
                <div className="sky-wizard-actions">
                  {flow.back ? (
                    <Button disabled={busy || adding} onClick={() => go(flow.back!)}>
                      {flow.back === 'overview' ? 'Back to overview' : 'Back'}
                    </Button>
                  ) : (
                    <span />
                  )}
                  {!guide && <span className="sky-wizard-hint">Number keys choose, Enter continues</span>}
                  <Button variant="primary" loading={busy} disabled={!flow.ready || adding} onClick={next}>
                    {flow.primary.label}
                  </Button>
                </div>
              )}
            </>
          )}
        </fieldset>
        {!wide && <Rail plan={plan} answers={answers} today={today} />}
      </div>
    </div>
  )
}
