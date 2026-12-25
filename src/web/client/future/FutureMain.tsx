import { Button } from '@mantine/core'
import { type ReactNode, useCallback, useEffect, useState } from 'react'
import type {
  DecisionSuggestion,
  FutureDecision,
  FutureReport,
  RecordDecisionResult,
} from '../../../service/handler/future/types.ts'
import { AddGoalDialog } from './AddGoalDialog.tsx'
import { niceDate } from './dates.ts'
import { DecisionPage } from './DecisionPage.tsx'
import { DecisionProposal } from './DecisionProposal.tsx'
import { DecisionsList } from './DecisionsList.tsx'
import { FutureLink } from './FutureLink.tsx'
import { GoalBlock } from './GoalBlock.tsx'
import { GoalPage } from './GoalPage.tsx'
import { PastGoals } from './PastGoals.tsx'
import { RecordDecisionDialog } from './RecordDecisionDialog.tsx'
import { futureRequest } from './request.ts'
import { decisionHref, type FutureRoute, goalHref, wizardHref } from './routes.ts'
import { TieLink } from './TieLink.tsx'
import { useFutureReport } from './useFutureReport.ts'
import { useGoal } from './useGoal.ts'
import { Wizard } from './wizard/Wizard.tsx'
import { WizardStart } from './wizard/WizardStart.tsx'
import { listed } from './words.ts'
import './FutureMain.css'

export interface DecisionActions {
  mark: (item: FutureDecision) => void
  proposal: (item: FutureDecision) => ReactNode
}

/** The decisions that still bind what the person does, once, above the goals they serve. */
function InForce({ report, navigate }: { report: FutureReport; navigate: (to: string) => void }) {
  if (!report.inForce.length) return null
  return (
    <section className="sky-future-panel" aria-labelledby="sky-future-in-force">
      <h3 id="sky-future-in-force">In Force Across Your Goals</h3>
      <ul>
        {report.inForce.map((decision) => (
          <li key={decision.file}>
            <TieLink kind="decision" {...decision} navigate={navigate} />
            <span className="sky-future-why">
              {decision.since ? `In force since ${niceDate(decision.since, report.today)}. ` : ''}
              {decision.goals.length === 0
                ? 'Not tied to a goal yet.'
                : decision.goals.length > 1 && decision.goals.length === report.goals.length
                  ? `Serves all ${decision.goals.length} goals.`
                  : `Serves ${listed(decision.goals.map((goal) => goal.title))}.`}
            </span>
          </li>
        ))}
      </ul>
    </section>
  )
}

/**
 * Future: the goals being pursued, where each stands, and what is working
 * toward it. `/future` lists them; `/future/goals/<name>` is one goal's page.
 */
export function FutureMain({ route, navigate }: { route: FutureRoute; navigate: (to: string) => void }) {
  const { report, error, refresh } = useFutureReport(route.run)
  const [adding, setAdding] = useState(false)
  const [recording, setRecording] = useState<{ item: FutureDecision; suggestion?: DecisionSuggestion } | null>(null)
  const [notice, setNotice] = useState<{ title: string; result: RecordDecisionResult } | null>(null)
  useEffect(() => {
    setRecording(null)
    setNotice(null)
  }, [route.decision, route.tab, route.adding, route.goal])
  const suggestionFor = (item: FutureDecision) =>
    report?.review?.suggestions.find((s) => s.name === item.name && s.revision === item.revision)
  const saved = async (item: FutureDecision, result: RecordDecisionResult) => {
    await refresh()
    setRecording(null)
    setNotice({ title: item.title, result })
  }
  const actions: DecisionActions = {
    mark: (item) => setRecording({ item, suggestion: suggestionFor(item) }),
    proposal: (item) => {
      const suggestion = suggestionFor(item)
      return (
        suggestion &&
        report && (
          <DecisionProposal
            key={suggestion.id}
            suggestion={suggestion}
            checking={!!report.review?.checking}
            today={report.today}
            edit={() => setRecording({ item, suggestion })}
            refresh={refresh}
            saved={(result) => saved(item, result)}
          />
        )
      )
    },
  }
  const wanted = route.goal?.toLowerCase()
  const active = wanted === undefined ? undefined : report?.goals.find((item) => item.name.toLowerCase() === wanted)
  // A goal that is not among the active ones may have ended: its page is read on its own.
  const other = useGoal(route.goal !== null && report && !active ? route.goal : null)
  const ended = other.view && other.view.goal.name.toLowerCase() === wanted ? other.view.goal : undefined
  const goal = active ?? ended
  const changed = async () => {
    await refresh()
    await other.refresh()
  }
  // The tab names the goal that is open; while it loads, or when it is gone, it still says which area this is.
  // A wizard run and a decision's page name the tab themselves: the run while it thinks and then by the
  // decision's wording, the page by the decision's title.
  // A to-do opens the exact question while deciding and the permanent decision afterwards.
  const linked = route.assumption === undefined ? undefined : report?.wizards.find((w) => w.open === route.decision)
  const runId = route.run ?? linked?.id
  const opened = runId ?? route.decision
  const [ownTitle, setOwnTitle] = useState<{ of: string; title: string } | null>(null)
  const named = useCallback((text: string) => setOwnTitle(opened ? { of: opened, title: text } : null), [opened])
  const title =
    goal?.title ??
    (ownTitle?.of === opened ? ownTitle?.title : null) ??
    (route.adding ? 'New Decision' : route.decision ? 'Decision' : route.tab === 'decisions' ? 'Decisions' : 'Future')
  useEffect(() => {
    document.title = `sky · ${title}`
  }, [title])

  return (
    <div className="sky-main sky-future">
      <div className="sky-scroll">
        <div className="sky-future-col">
          {notice && (
            <div className="sky-record-notice" role="status">
              <span>
                Saved{' '}
                <FutureLink className="sky-future-text-link" navigate={navigate} to={decisionHref(notice.result.name)}>
                  {notice.title}
                </FutureLink>
                .
              </span>
              <Button size="compact-sm" onClick={() => setNotice(null)}>
                Dismiss
              </Button>
              {notice.result.warnings.map((warning) => (
                <p key={warning} role="alert">
                  {warning}
                </p>
              ))}
            </div>
          )}
          {error && (
            <div className="sky-future-error" role="alert">
              {error}{' '}
              <Button variant="secondary" size="compact-sm" onClick={() => void refresh()}>
                Retry
              </Button>
            </div>
          )}
          {!report ? (
            !error && (
              <p className="sky-future-hint" role="status">
                {route.tab === 'decisions' ? 'Loading your decisions…' : 'Loading your goals…'}
              </p>
            )
          ) : route.goal !== null ? (
            goal ? (
              <GoalPage key={goal.name} goal={goal} today={report.today} navigate={navigate} onChanged={changed} />
            ) : !other.missing ? (
              <p className="sky-future-hint" role="status">
                Loading this goal…
              </p>
            ) : (
              <div className="sky-future-empty">
                <h2>This goal isn’t here</h2>
                <p>“{route.goal}” is not one of your goals. It may have been renamed.</p>
                <Button variant="primary" onClick={() => navigate('/future')}>
                  See your goals
                </Button>
              </div>
            )
          ) : runId ? (
            <Wizard
              key={runId + '/' + route.assumption}
              id={runId}
              assumption={route.assumption}
              latest={report.wizards.find((w) => w.id === runId)}
              today={report.today}
              navigate={navigate}
              onTitle={named}
              onChanged={refresh}
            />
          ) : route.decision !== null ? (
            <DecisionPage
              key={route.decision}
              name={route.decision}
              navigate={navigate}
              onTitle={named}
              actions={actions}
              latest={report.decisions.find((item) => item.name.toLowerCase() === route.decision?.toLowerCase())}
            />
          ) : route.adding ? (
            <WizardStart navigate={navigate} onChanged={refresh} />
          ) : (
            <>
              <header className="sky-future-head">
                <div>
                  <h1>Future</h1>
                  <p className="sky-future-sub">
                    <span>The future you want, and what shapes it.</span>
                  </p>
                </div>
                {route.tab === 'decisions'
                  ? report.decisions.length + report.wizards.length > 0 && (
                      <Button variant="primary" onClick={() => navigate(wizardHref())}>
                        ＋ Add a decision
                      </Button>
                    )
                  : report.goals.length > 0 && (
                      <Button variant="primary" onClick={() => setAdding(true)}>
                        ＋ Add a goal
                      </Button>
                    )}
              </header>
              <nav className="sky-future-tabs" aria-label="Future">
                <FutureLink to="/future" navigate={navigate} current={route.tab === 'goals'}>
                  Goals<small>{report.goals.length}</small>
                </FutureLink>
                <FutureLink to="/future/decisions" navigate={navigate} current={route.tab === 'decisions'}>
                  Decisions
                  <small>
                    {report.decisions.filter((decision) => decision.state !== 'decided').length +
                      report.wizards.filter((wizard) => !wizard.open).length}
                  </small>
                </FutureLink>
              </nav>
              {route.tab === 'decisions' ? (
                <DecisionsList
                  actions={actions}
                  review={report.review}
                  onRefresh={refresh}
                  decisions={report.decisions}
                  wizards={report.wizards}
                  onDiscard={async ({ id, revision }) => {
                    await futureRequest(`/decisions/wizard/${id}/discard`, { revision })
                    await refresh()
                  }}
                  today={report.today}
                  navigate={navigate}
                  onAdd={() => navigate(wizardHref())}
                />
              ) : (
                <>
                  <InForce report={report} navigate={navigate} />
                  {report.goals.length ? (
                    <div className="sky-future-goals">
                      {report.goals.map((item) => (
                        <GoalBlock key={item.name} goal={item} today={report.today} navigate={navigate} />
                      ))}
                    </div>
                  ) : (
                    <div className="sky-future-empty">
                      <h2>{report.past.length ? 'Nothing in progress' : 'Start with one goal'}</h2>
                      <p>
                        Name one outcome you want. Sky keeps it in view in every chat and when it picks what matters
                        each day, and this page shows how far it has come.
                      </p>
                      <Button variant="primary" onClick={() => setAdding(true)}>
                        ＋ Add a goal
                      </Button>
                    </div>
                  )}
                  <PastGoals goals={report.past} today={report.today} navigate={navigate} />
                </>
              )}
            </>
          )}
        </div>
      </div>
      {recording && report && (
        <RecordDecisionDialog
          item={recording.item}
          suggestion={recording.suggestion}
          today={report.today}
          close={() => setRecording(null)}
          saved={(result) => saved(recording.item, result)}
        />
      )}
      {adding && (
        <AddGoalDialog
          onClose={() => setAdding(false)}
          onCreated={async (name) => {
            // Read first, so the new goal's page opens on the goal and not on "isn't here".
            await refresh()
            setAdding(false)
            navigate(goalHref(name))
          }}
        />
      )}
    </div>
  )
}
