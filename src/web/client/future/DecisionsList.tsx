import { Button } from '@mantine/core'
import { useState } from 'react'
import { assumptionHref } from '#lib/decisionWizard/followUp.ts'
import type { WizardSummary } from '#lib/decisionWizard/session.ts'
import type { DecisionReviewView, FutureDecision } from '../../../service/handler/future/types.ts'
import { niceDate } from './dates.ts'
import { FutureLink } from './FutureLink.tsx'
import type { DecisionActions } from './FutureMain.tsx'
import { Mark } from './Mark.tsx'
import { FutureRequestError, futureRequest } from './request.ts'
import { wizardHref } from './routes.ts'
import { TieLink } from './TieLink.tsx'
import { listed } from './words.ts'

const TITLE: Record<FutureDecision['state'], string> = { open: 'To Decide', inForce: 'In Force', decided: 'Decided' }
const STANDS: Record<WizardSummary['status'], string> = {
  thinking: 'Sky is thinking it through',
  ready: 'Ready to pick up',
  failed: 'Sky could not finish thinking',
}

/**
 * The decisions that still ask something of the person: the ones being worked
 * through in the wizard, the open ones and the ones in force. The ones already
 * made and carried out are history, so they stay out of the way until asked for.
 */
export function DecisionsList({
  decisions,
  actions,
  review,
  onRefresh,
  wizards,
  today,
  navigate,
  onAdd,
  onDiscard,
}: {
  decisions: FutureDecision[]
  actions: DecisionActions
  review?: DecisionReviewView
  onRefresh: () => Promise<void>
  /** Wizard runs that were started and not finished */
  wizards: WizardSummary[]
  today: string
  navigate: (to: string) => void
  onAdd: () => void
  onDiscard: (wizard: WizardSummary) => Promise<void>
}) {
  const [showDecided, setShowDecided] = useState(false)
  const [checking, setChecking] = useState(false)
  const [checkError, setCheckError] = useState('')
  const check = async () => {
    setChecking(true)
    setCheckError('')
    try {
      await futureRequest('/decisions/check', {})
      await onRefresh()
    } catch (failure) {
      setCheckError((failure as Error).message)
    } finally {
      setChecking(false)
    }
  }
  // Confirm exactly the version offered, even if the list refreshes while the prompt is open.
  const [discarding, setDiscarding] = useState<WizardSummary | null>(null)
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState('')
  const discard = async (wizard: WizardSummary) => {
    setBusy(true)
    setProblem('')
    try {
      await onDiscard(wizard)
      setDiscarding(null)
    } catch (failure) {
      setProblem(
        failure instanceof FutureRequestError && failure.code === 'wizard_changed'
          ? 'This decision changed elsewhere. Sky kept it. Refresh the list to review it.'
          : (failure as Error).message,
      )
    } finally {
      setBusy(false)
    }
  }
  // A run saved as open is listed as that open decision; the rest are not in the notebook yet.
  const unfinished = wizards.filter((wizard) => !wizard.open)
  if (!decisions.length && !unfinished.length)
    return (
      <div className="sky-future-empty">
        <h2>No decisions yet</h2>
        <p>
          Write down a decision you are facing, or one you have made. Sky keeps the open ones and the ones in force in
          view in every chat.
        </p>
        <Button variant="primary" onClick={onAdd}>
          ＋ Add a decision
        </Button>
      </div>
    )
  const when = (decision: FutureDecision): string | null => {
    const since = decision.since ? niceDate(decision.since, today) : null
    if (decision.state === 'open')
      return decision.target ? `Decide by ${niceDate(decision.target, today)}` : since && `Open since ${since}`
    return since && (decision.state === 'inForce' ? `Since ${since}` : `Decided ${since}`)
  }
  const group = (state: FutureDecision['state']) => {
    const rows = decisions.filter((decision) => decision.state === state)
    if (!rows.length) return null
    if (state === 'open') {
      const updates = new Set(wizards.filter((w) => w.reviewAt !== undefined).map((w) => w.open))
      rows.sort((a, b) => Number(updates.has(b.name)) - Number(updates.has(a.name)))
    }
    return (
      <section className="sky-future-section" aria-labelledby={`sky-future-decisions-${state}`}>
        <h2 id={`sky-future-decisions-${state}`}>
          {TITLE[state]}
          <small>{rows.length}</small>
        </h2>
        {state === 'open' && review && (
          <div className="sky-record-check">
            <span role="status">
              {review.checking || checking
                ? 'Checking the last 14 days…'
                : checkError ||
                  review.error ||
                  (review.checked === today && !review.suggestions.length
                    ? 'No decisions to confirm from today’s check.'
                    : 'Sky checks recent notes during day review. You confirm each decision.')}
            </span>
            <Button size="compact-sm" disabled={checking || review.checking} onClick={() => void check()}>
              Check recent notes
            </Button>
          </div>
        )}
        <div className="sky-future-rows">
          {rows.map((decision) => {
            const run = wizards.find((wizard) => wizard.open === decision.name)
            return (
              <div className="sky-future-row sky-record-row" key={decision.file}>
                <div>
                  <TieLink
                    kind="decision"
                    name={decision.name}
                    title={decision.title}
                    file={decision.file}
                    navigate={navigate}
                  />
                  <span className="sky-future-under">
                    {run?.next ??
                      (decision.goals.length
                        ? `Weighs on ${listed(decision.goals.map((goal) => goal.title))}`
                        : 'Not tied to a goal')}
                  </span>
                  {when(decision) && <span className="sky-future-meta">{when(decision)}</span>}
                </div>
                {state === 'open' && (
                  <>
                    <div className="sky-record-actions">
                      {run && (
                        <FutureLink
                          to={
                            run.reviewAt === undefined
                              ? wizardHref(run.id)
                              : assumptionHref(decision.name, run.reviewAt)
                          }
                          navigate={navigate}
                          className="sky-future-text-link"
                        >
                          {run.reviewAt === undefined ? 'Continue deciding' : 'Review assumption'}
                        </FutureLink>
                      )}
                      <Button size="sm" variant="default" onClick={() => actions.mark(decision)}>
                        Mark as decided
                      </Button>
                    </div>
                    {actions.proposal(decision)}
                  </>
                )}
              </div>
            )
          })}
        </div>
      </section>
    )
  }
  const decided = decisions.filter((decision) => decision.state === 'decided').length
  return (
    <>
      {unfinished.length > 0 && (
        <section className="sky-future-section" aria-labelledby="sky-future-decisions-unfinished">
          <h2 id="sky-future-decisions-unfinished">
            Being Worked Through<small>{unfinished.length}</small>
          </h2>
          <div className="sky-future-rows">
            {unfinished.map((wizard) => (
              <div className="sky-future-row" key={wizard.id}>
                <span>
                  <FutureLink to={wizardHref(wizard.id)} navigate={navigate} className="sky-future-item">
                    <Mark kind="decision" />
                    <span>{wizard.title}</span>
                  </FutureLink>
                  {discarding?.id !== wizard.id && (
                    <button
                      type="button"
                      className="sky-future-remove sky-future-row-action"
                      onClick={() => {
                        setProblem('')
                        setDiscarding(wizard)
                      }}
                    >
                      Discard
                    </button>
                  )}
                  <span className="sky-future-under">Not in your notebook yet. It is saved when you finish.</span>
                  {discarding?.id === wizard.id && (
                    <span className="sky-future-row-confirm" role="group" aria-label={`Discard “${wizard.title}”?`}>
                      <span>{problem || 'Discard this? Sky’s thinking and your answers so far are deleted.'}</span>
                      {problem ? (
                        <Button
                          size="compact-sm"
                          onClick={() => {
                            setDiscarding(null)
                            void onRefresh()
                          }}
                        >
                          Refresh list
                        </Button>
                      ) : (
                        <Button
                          variant="danger-quiet"
                          size="compact-sm"
                          loading={busy}
                          onClick={() => void discard(discarding)}
                        >
                          Discard
                        </Button>
                      )}
                      <Button size="compact-sm" disabled={busy} onClick={() => setDiscarding(null)}>
                        Keep it
                      </Button>
                    </span>
                  )}
                </span>
                <span className="sky-future-meta">{STANDS[wizard.status]}</span>
              </div>
            ))}
          </div>
        </section>
      )}
      {decided === decisions.length && !unfinished.length && (
        <p className="sky-future-hint sky-future-quiet">Nothing to decide, and nothing in force.</p>
      )}
      {group('open')}
      {group('inForce')}
      {decided > 0 && (
        <p className="sky-future-more">
          <button
            type="button"
            className="sky-showlink"
            aria-expanded={showDecided}
            onClick={() => setShowDecided((shown) => !shown)}
          >
            {showDecided ? 'Hide decided' : `Show ${decided} decided`}
          </button>
        </p>
      )}
      {showDecided && group('decided')}
    </>
  )
}
