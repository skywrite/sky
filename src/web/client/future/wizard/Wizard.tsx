import { Button } from '@mantine/core'
import { useCallback, useEffect, useRef, useState } from 'react'
import type { DecidedAnswers, DecidingAnswers, WizardAnswers } from '#lib/decisionWizard/answers.ts'
import { decidedDefaults, decidingDefaults } from '#lib/decisionWizard/defaults.ts'
import { deferred, needsEstimate, needsRelevance, type Inquiry } from '#lib/decisionWizard/guidance.ts'
import type { DecidingPlan } from '#lib/decisionWizard/plan.ts'
import { readinessForStep, evidenceStep } from '#lib/decisionWizard/readiness.ts'
import {
  decidedReady,
  decidedScreens,
  decidingReady,
  decidingScreens,
  pathOf,
  STAGES,
} from '#lib/decisionWizard/screens.ts'
import type { WizardSaved, WizardSession } from '#lib/decisionWizard/session.ts'
import { niceDate } from '../dates.ts'
import { FutureLink } from '../FutureLink.tsx'
import { futureRequest } from '../request.ts'
import { decisionHref, wizardHref } from '../routes.ts'
import { DecidedStep } from './DecidedStep.tsx'
import { DecidingStep } from './DecidingStep.tsx'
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
const withAll = (list: number[], from: number, to: number): number[] => {
  const added = Array.from({ length: Math.max(0, to - from) }, (_, n) => from + n)
  return [...list, ...added.filter((at) => !list.includes(at))]
}

/** What the person sees once the decision is in the notebook, and what happens next. */
function Saved({ saved, today, navigate }: { saved: WizardSaved; today: string; navigate: (to: string) => void }) {
  return (
    <section className="sky-wizard-q sky-wizard-start">
      <h2>{saved.open ? 'Saved as open' : 'Saved'}</h2>
      <p className="sky-wizard-lede">
        {saved.open
          ? 'It is on your Decisions list under To decide, with everything you have worked through. Pick it up there when you are ready to make the call.'
          : `It is on your Decisions list under ${saved.inForce ? 'In force' : 'Decided'}, dated ${saved.when ? niceDate(saved.when, today) : 'today'}.`}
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
 * One run of the decision wizard. Sky has thought the decision through once;
 * each step reads that plan and asks one question, answered by a click. The
 * person's answers are kept as they go, so a reload or a later visit picks up
 * at the same step.
 */
export function Wizard({
  id,
  today,
  navigate,
  onTitle,
  onChanged,
}: {
  id: string
  today: string
  navigate: (to: string) => void
  /** The page's tab title follows the run: thinking, then the decision's wording */
  onTitle: (title: string) => void
  /** The notebook or the list of runs changed: the lists behind this page should be read again */
  onChanged: () => Promise<void>
}) {
  const { run, error, act } = useRun(id)
  const [answers, setAnswers] = useState<WizardAnswers>({})
  const [at, setAt] = useState<string | null>(null)
  const [saved, setSaved] = useState<WizardSaved | null>(null)
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState('')
  // The name the decision has in the notebook, once it is written there as open.
  const [filedAs, setFiledAs] = useState<string | null>(null)
  const plan = run?.status === 'ready' ? run.plan : null
  const adding = Boolean(run?.adding && !run.adding.error)
  const working = !!run?.work
  const guide = plan?.kind === 'deciding' ? plan.guide : undefined

  // The page takes its answers from the server once per plan. A plan that changed (Sky thought again
  // from new wording, or worked out what the person typed in) brings the answers kept for it.
  const adopted = useRef<{ shape: string; options: number; wants: number } | null>(null)
  const counts = plan?.kind === 'deciding' ? { options: plan.options.length, wants: plan.wants.length } : null
  const shape =
    plan && run
      ? `${run.statement}:${plan.kind}:${counts?.options ?? 0}.${counts?.wants ?? 0}:${guide?.questions.length ?? 0}:${guide?.assessment?.pick ?? ''}`
      : ''
  useEffect(() => {
    if (!plan || !run) {
      // Sky is thinking again: whatever comes back is a new plan, even under the same wording.
      if (run && run.status !== 'ready') adopted.current = null
      return
    }
    // An assessment can reach the same conclusion after an edit. Adopt its new reasoning and step anyway.
    if (run.work && !run.work.error) {
      adopted.current = null
      return
    }
    if (adopted.current?.shape === shape) return
    const before = adopted.current
    let next: WizardAnswers = run.answers
    if (before && counts) {
      // What the person typed in joins what they had ticked, whichever of the page and Sky wrote last.
      let mine = next as DecidingAnswers
      if (counts.options > before.options)
        mine = { ...mine, options: withAll(mine.options ?? [], before.options, counts.options) }
      if (counts.wants > before.wants) mine = { ...mine, wants: withAll(mine.wants ?? [], before.wants, counts.wants) }
      next = mine
    }
    adopted.current = { shape, options: counts?.options ?? 0, wants: counts?.wants ?? 0 }
    setAnswers(next)
    setAt(run.step)
    setFiledAs(run.open)
  }, [plan, run, shape, counts?.options, counts?.wants])

  const screens = !plan
    ? []
    : plan.kind === 'deciding'
      ? decidingScreens(plan, answers as DecidingAnswers)
      : decidedScreens(plan)
  const index = Math.max(
    0,
    screens.findIndex((screen) => screen.id === at),
  )
  const screen = screens[index]
  const readiness =
    plan?.kind === 'deciding' ? readinessForStep(plan, answers as DecidingAnswers, screen?.id) : undefined
  const ready =
    !plan || !screen
      ? false
      : plan.kind === 'deciding'
        ? decidingReady(screen.id, plan, answers as DecidingAnswers)
        : decidedReady(screen.id, answers as DecidedAnswers)

  // Answers are kept on the server a moment after each change, one write after another.
  const queue = useRef<Promise<unknown>>(Promise.resolve())
  const pending = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const keep = useCallback(
    (next: WizardAnswers, step: string | null, now = false) => {
      queue.current = queue.current
        .catch(() => {})
        .then(() =>
          futureRequest<WizardSession>(`/decisions/wizard/${id}/progress`, {
            answers: next,
            step,
            // Leaving the step or the page: the notebook's copy of the decision is brought up to date now.
            ...(now ? { now: true } : {}),
          }),
        )
        .then((session) => {
          setFiledAs(session.open)
          return session
        })
      return queue.current
    },
    [id],
  )
  useEffect(() => {
    // While Sky works out an addition the answers are Sky's to change, so the page writes nothing.
    if (!plan || adopted.current?.shape !== shape || saved || adding || working || busy) return
    pending.current = setTimeout(
      () => void keep(answers, screen?.id ?? null).catch((failure: Error) => setProblem(failure.message)),
      400,
    )
    return () => clearTimeout(pending.current)
  }, [answers, screen?.id, plan, shape, saved, adding, working, busy, keep])
  /** Keep the answers now, ahead of a step that depends on the server having them. */
  const flush = () => {
    clearTimeout(pending.current)
    return keep(answers, screen?.id ?? null, true)
  }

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
    // A save in flight has already read the answers; a change now would be lost or half kept.
    if (busy || working) return
    setAnswers((current) => ({ ...current, ...patch }) as WizardAnswers)
  }
  const go = (to: number) => {
    const requested = screens[to]
    if (!requested || !plan || working || busy) return
    const targetId = readiness ? (evidenceStep(requested.id, readiness) ?? requested.id) : requested.id
    setProblem('')
    const nextAnswers =
      plan.kind === 'deciding'
        ? decidingDefaults(targetId, plan, answers as DecidingAnswers)
        : decidedDefaults(targetId, plan, answers as DecidedAnswers)
    if (guide) {
      clearTimeout(pending.current)
      void keep(nextAnswers, targetId).catch((failure: Error) => setProblem(failure.message))
    }
    setAnswers(nextAnswers)
    setAt(targetId)
    document.querySelector('.sky-future .sky-scroll')?.scrollTo(0, 0)
  }
  const guarded = async (work: () => Promise<void>) => {
    if (busy) return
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
  const work = (job: { kind: 'investigate' | 'frontier' | 'manual'; inquiry?: Inquiry }) =>
    void guarded(async () => {
      if (!working) await flush()
      const changed = await act('/work', job)
      if (!changed.work) setAt(changed.step)
      document.querySelector('.sky-future .sky-scroll')?.scrollTo(0, 0)
    })
  const checkAt = screen?.id.startsWith('check:') ? Number(screen.id.slice(6)) : -1
  const question = guide?.questions[checkAt]
  const check = (answers as DecidingAnswers).checks?.[checkAt]
  const lastCheck = !!question && checkAt === (guide?.questions.length ?? 0) - 1
  const waiting = lastCheck && readiness?.state === 'waiting'
  const pauseHere = waiting && readiness.at === checkAt
  const continueInvestigation = lastCheck && !waiting && deferred(check)
  const next = () => {
    if (!plan || !screen || !ready || busy || adding || working || saved) return
    if (guide) {
      if (screen.id === 'instinct' && !(answers as DecidingAnswers).sealed) {
        void guarded(async () => {
          clearTimeout(pending.current)
          const target = decidingDefaults(
            'wants',
            plan as DecidingPlan,
            { ...answers, sealed: true } as DecidingAnswers,
          )
          await keep(target, 'wants', true)
          delete target.instinct
          setAnswers(target)
          setAt('wants')
          document.querySelector('.sky-future .sky-scroll')?.scrollTo(0, 0)
        })
        return
      }
      if (pauseHere) {
        later()
        return
      }
      if (continueInvestigation || (screen.id === 'trade' && !guide.questions.length)) {
        work({ kind: 'investigate' })
        return
      }
      if (screen.id === 'call') {
        work({ kind: 'frontier' })
        return
      }
    }
    if (screen.id === 'answer' && (answers as DecidingAnswers).final === 'again') {
      // "Look at the options again" is a way back, not an answer to keep.
      setAnswers((current) => ({ ...current, final: undefined }))
      setAt('call')
      return
    }
    if (screen.id === 'open' || screen.id === 'record') {
      void guarded(async () => {
        await flush()
        const path = screen.id === 'open' ? 'open' : 'save'
        const result = await futureRequest<WizardSaved>(`/decisions/wizard/${id}/${path}`, {})
        setSaved(result)
        await onChanged()
        if (guide && !result.warnings.length) navigate(decisionHref(result.name))
      })
      return
    }
    go(index + 1)
  }
  useWizardKeys(next)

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
  if (!plan || !screen)
    return (
      <div className="sky-wizard">
        {crumbs}
        <h1>{title}</h1>
        <section className="sky-wizard-q sky-wizard-start">
          <Thinking
            run={run}
            onRetry={() => void guarded(async () => void (await act('/retry')))}
            onDiscard={() =>
              void guarded(async () => {
                await futureRequest(`/decisions/wizard/${id}/discard`, {})
                await onChanged()
                navigate('/future/decisions')
              })
            }
          />
          {thinking && error && <p role="alert">Sky couldn’t refresh progress. {error} Trying again…</p>}
          {problem && (
            <p className="sky-wizard-flag" role="alert">
              {problem}
            </p>
          )}
        </section>
      </div>
    )

  const stages = STAGES[pathOf(plan, answers)]
  const wide = !!guide || screen.id === 'call' || screen.id === 'record'
  // A Sky chat about this decision, beside the wizard. The chat is told the decision as it stands each turn,
  // so what was just answered is kept first.
  const talk = () => {
    // The chat is told the decision as it stands each turn, so what was just answered is kept first.
    if (!working) void flush().catch((failure: Error) => setProblem(failure.message))
    talkItThrough(id, title, wizardHref(id))
  }
  const later = () =>
    void guarded(async () => {
      if (!working && !adding) await flush()
      await onChanged()
      navigate('/future/decisions')
    })
  const guidedNext = pauseHere
    ? 'Save and finish later'
    : waiting
      ? 'Review missing evidence'
      : screen.id === 'instinct' && !(answers as DecidingAnswers).sealed
        ? 'Seal first instinct'
        : screen.id === 'trade' && !guide?.questions.length
          ? 'Investigate with Sky'
          : screen.id === 'call'
            ? 'Get Frontier assessment'
            : screen.id === 'answer'
              ? 'Plan first action'
              : screen.id === 'record'
                ? 'Mark as decided'
                : screen.id === 'forecast'
                  ? 'Compare options'
                  : continueInvestigation
                    ? 'Find the next question'
                    : lastCheck
                      ? 'Review outcomes'
                      : 'Continue'
  return (
    <div className="sky-wizard" data-view="steps" data-guided={!!guide || undefined}>
      {crumbs}
      <div className="sky-wizard-head">
        <h1>{title}</h1>
        <div className="sky-wizard-head-actions">
          <Button
            onClick={(event) => {
              // Focus goes back to the page, so Enter still continues the wizard and does not open the chat again.
              event.currentTarget.blur()
              talk()
            }}
          >
            Talk it through
          </Button>
          <Button disabled={busy} onClick={later}>
            Finish later
          </Button>
        </div>
      </div>
      {filedAs && plan.kind === 'deciding' && !guide && (
        <p className="sky-wizard-filed">In your notebook as an open decision. Sky updates it at each step.</p>
      )}
      {guide && (
        <div className="sky-guide-status">
          <span className="sky-future-state" data-state="open">
            Open
          </span>
          {(answers as DecidingAnswers).by && <span>Decide by {(answers as DecidingAnswers).by}</span>}
          {(answers as DecidingAnswers).sealed && <span>First instinct sealed</span>}
          <span>{stages[screen.stage]}</span>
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
        <section className="sky-wizard-q" aria-label={stages[screen.stage]}>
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
                      onClick={() => work({ kind: run.work!.kind, inquiry: run.work!.inquiry })}
                    >
                      Try again
                    </Button>
                    {run.work.inquiry && (
                      <Button onClick={() => work({ kind: 'manual', inquiry: run.work!.inquiry })}>
                        Use my evidence
                      </Button>
                    )}
                    <Button onClick={() => void guarded(async () => void (await act('/dismiss')))}>
                      Back to decision
                    </Button>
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
                <GuidedStep
                  key={screen.id}
                  screen={screen.id}
                  plan={plan}
                  answers={answers as DecidingAnswers}
                  set={set}
                  today={today}
                  ready={ready}
                  readiness={readiness}
                  ask={(inquiry, manual) => work({ kind: manual ? 'manual' : 'investigate', inquiry })}
                  go={(key) => go(screens.findIndex((s) => s.id === key))}
                >
                  <DecidingStep
                    screen={screen.id}
                    plan={plan}
                    answers={answers as DecidingAnswers}
                    set={set}
                    today={today}
                    adding={run.adding}
                    onAdd={async (kind, text, call) => {
                      await flush()
                      await act('/add', { kind, text, ...(call ? { call: true, because: call.because } : {}) })
                    }}
                    onDropAddition={() => void guarded(async () => void (await act('/drop')))}
                    onRetryAddition={() =>
                      void guarded(async () => {
                        const held = run.adding
                        if (!held) return
                        const { kind, text, call, because } = held
                        await act('/add', { kind, text, ...(call ? { call: true, because: because ?? '' } : {}) })
                      })
                    }
                    onReword={async (text) => {
                      await flush()
                      await act('/reword', { text })
                    }}
                  />
                </GuidedStep>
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
              <div className="sky-wizard-actions">
                {index > 0 ? (
                  <Button disabled={busy || adding} onClick={() => go(index - 1)}>
                    Back
                  </Button>
                ) : (
                  <span />
                )}
                {!guide && <span className="sky-wizard-hint">Number keys choose, Enter continues</span>}
                {!(question && (needsEstimate(question, check) || needsRelevance(question, check))) && (
                  <Button variant="primary" loading={busy} disabled={!ready || adding} onClick={next}>
                    {guide
                      ? guidedNext
                      : screen.id === 'open'
                        ? 'Save as open'
                        : screen.id === 'record'
                          ? 'Save decision'
                          : 'Continue'}
                  </Button>
                )}
              </div>
            </>
          )}
          {problem && (
            <p className="sky-wizard-flag" role="alert">
              {problem}
            </p>
          )}
        </section>
        {!wide && <Rail plan={plan} answers={answers} today={today} />}
      </div>
    </div>
  )
}
