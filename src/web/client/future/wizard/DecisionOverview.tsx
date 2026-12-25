import { Button } from '@mantine/core'
import { useLayoutEffect, useRef, useState } from 'react'
import { verification } from '#lib/decisionWizard/followUp.ts'
import {
  CHECK_KINDS,
  CHECK_LABEL,
  checkKind,
  checkReady,
  checkStatus,
  deferred,
  eligible,
  estimateLabel,
  excluded,
  followUp,
  nameOptions,
  needsEstimate,
  needsRelevance,
  selected,
  type CheckKind,
  type Inquiry,
} from '#lib/decisionWizard/guidance.ts'
import { overviewFocus, suggestedAssumptions } from '#lib/decisionWizard/overview.ts'
import { BANDS } from '#lib/decisionWizard/plan.ts'
import { orderedWants } from '#lib/decisionWizard/screens.ts'
import { AssumptionStep } from './AssumptionStep.tsx'
import { Chips } from './Chips.tsx'
import { Choices } from './Choices.tsx'
import { CompareGrid } from './CompareGrid.tsx'
import { DecidingStep, type DecidingStepProps } from './DecidingStep.tsx'
import { OddsScale } from './OddsScale.tsx'
import './DecisionOverview.css'

type Props = DecidingStepProps & {
  ask: (inquiry?: Inquiry, manual?: boolean) => void
  go: (id: string) => void
  inspect?: number
  followUp: (kind: 'todo' | 'reviewed', at: number) => void
  recheck: (at: number) => void
}

function AddAssumption({ plan, answers, ask }: Pick<Props, 'plan' | 'answers' | 'ask'>) {
  const [belief, write] = useState('')
  const [option, choose] = useState('')
  const [impact, explain] = useState('')
  const [kind, setKind] = useState<CheckKind | ''>('')
  const value = { belief, impact, kind: kind || undefined, option: option === '' ? null : Number(option) }
  return (
    <>
      <label className="sky-guide-field">
        What are you counting on?
        <textarea value={belief} rows={2} maxLength={2000} onChange={(e) => write(e.currentTarget.value)} />
      </label>
      <label className="sky-guide-field">
        How should Sky check this?
        <select value={kind} onChange={(e) => setKind(e.currentTarget.value as CheckKind | '')}>
          <option value="">Let Sky work it out</option>
          {CHECK_KINDS.map((key) => (
            <option key={key} value={key}>
              {CHECK_LABEL[key]}
            </option>
          ))}
        </select>
      </label>
      <label className="sky-guide-field">
        Which option depends on it?
        <select value={option} onChange={(e) => choose(e.currentTarget.value)}>
          <option value="">The whole decision</option>
          {eligible(plan, answers).map((n) => (
            <option key={n} value={n}>
              {plan.options[n]!.title}
            </option>
          ))}
        </select>
      </label>
      <label className="sky-guide-field">
        What would change if you were wrong?
        <textarea value={impact} rows={2} maxLength={2000} onChange={(e) => explain(e.currentTarget.value)} />
      </label>
      <div className="sky-guide-row">
        <Button disabled={!belief.trim()} variant="primary" onClick={() => ask(value)}>
          Check my notebook
        </Button>
        <Button disabled={!belief.trim()} onClick={() => ask(value, true)}>
          Use my evidence
        </Button>
      </div>
    </>
  )
}

function Tradeoffs({ plan, answers: a, set }: Pick<Props, 'plan' | 'answers' | 'set'>) {
  const suggestions = [
    ...new Set([
      ...(plan.guide?.sacrifices ?? []),
      'Nothing yet. I need more information.',
      ...(a.sacrifice ? [a.sacrifice] : []),
    ]),
  ]
  const priority = plan.wants[(a.wants?.length === 1 ? a.wants[0] : a.top) ?? -1]
  return (
    <>
      <h2>What are you willing to sacrifice?</h2>
      <p className="sky-wizard-lede">
        {priority
          ? `Your first priority is “${priority.title}”. What could give way to protect it?`
          : 'What can give way to protect what matters most?'}
      </p>
      <Choices
        label="Acceptable tradeoff"
        items={suggestions.map((title) => ({ id: title, title }))}
        picked={a.sacrifice ? [a.sacrifice] : []}
        onPick={(sacrifice) => set({ sacrifice })}
        other={{
          label: 'Something else…',
          hint: 'Describe the tradeoff in your own words.',
          onUse: (sacrifice) => set({ sacrifice }),
        }}
      />
      <details>
        <summary>Timing, Reversibility and Consequences</summary>
        <label className="sky-guide-field">
          Decide by
          <input type="date" value={a.by ?? ''} onChange={(e) => set({ by: e.currentTarget.value })} />
        </label>
        {(
          [
            ['urgency', 'How urgent is this?', ['Now', 'Soon', 'Flexible']],
            ['reversibility', 'How easy is it to undo?', ['Easy', 'Costly', 'Very hard']],
            ['consequences', 'How much is at stake?', ['Low', 'Moderate', 'High']],
          ] as const
        ).map(([key, name, values]) => (
          <div key={key}>
            <p className="sky-wizard-group">{name}</p>
            <Chips
              label={name}
              labels={[...values]}
              picked={[values.findIndex((v) => v === a[key])]}
              onPick={(n) => set({ [key]: values[n] })}
            />
          </div>
        ))}
      </details>
    </>
  )
}

function Alternatives({ plan, answers: a, set, go }: Props) {
  return (
    <section className="sky-overview-section" id="decision-options" tabIndex={-1}>
      <div className="sky-overview-heading">
        <h2>Options and Outcomes</h2>
        <button className="sky-wizard-link" onClick={() => go('options')}>
          Change options
        </button>
      </div>
      <p className="sky-wizard-note">Estimate the chance of each outcome. Sky’s odds appear after yours.</p>
      {selected(plan, a).map((n) => {
        const option = plan.options[n]!
        const mine = a.odds?.[n]
        const aside = excluded(plan, a, n)
        return (
          <details className="sky-overview-item" key={n} data-option={n}>
            <summary>
              <span>
                <strong>{option.title}</strong>
                <span>{option.outcomes[0]?.text || option.question}</span>
              </span>
              {aside ? (
                <b>Set aside</b>
              ) : mine === undefined ? (
                <b>Estimate odds</b>
              ) : (
                <span className="sky-overview-odds">
                  <b>You {BANDS[mine]}</b>
                  <span>Sky {BANDS[option.odds]}</span>
                </span>
              )}
            </summary>
            <div className="sky-overview-body sky-guide-option">
              <p>{option.why}</p>
              {aside ? (
                <p className="sky-wizard-note">
                  You ruled out an assumption this option depends on. Revisit it below to restore the option.
                </p>
              ) : (
                <>
                  <h3>{option.question || option.outcomes[0]?.text}</h3>
                  <OddsScale
                    label={option.title}
                    mine={mine}
                    sky={option.odds}
                    onPick={(value) => set({ odds: { ...a.odds, [n]: value } })}
                  />
                  {mine !== undefined && (
                    <>
                      <p className="sky-wizard-note">{option.oddsWhy}</p>
                      {option.outside && <p className="sky-wizard-note">{option.outside}</p>}
                      {(Math.abs(mine - option.odds) >= 2 || a.oddsNote?.[n] !== undefined) && (
                        <label className="sky-guide-field">
                          What might Sky be missing?
                          <textarea
                            rows={2}
                            maxLength={2000}
                            value={a.oddsNote?.[n] ?? ''}
                            onChange={(e) => set({ oddsNote: { ...a.oddsNote, [n]: e.currentTarget.value } })}
                          />
                        </label>
                      )}
                    </>
                  )}
                </>
              )}
              <p>
                <strong>For</strong> · {option.for}
              </p>
              <p>
                <strong>Against</strong> · {option.against}
              </p>
              {option.breaks && (
                <p>
                  <strong>Conflicts with</strong> · {option.breaks}
                </p>
              )}
              {option.outcomes.length > 1 && (
                <>
                  <h3>What else could happen?</h3>
                  <ul>
                    {option.outcomes.slice(1).map((o, j) => (
                      <li key={j}>{o.text}</li>
                    ))}
                  </ul>
                </>
              )}
            </div>
          </details>
        )
      })}
      {eligible(plan, a).length > 1 && (
        <details className="sky-overview-grid">
          <summary>Compare against your priorities</summary>
          <p className="sky-wizard-note">Select a cell to correct Sky’s assessment. Frontier will use your edits.</p>
          <CompareGrid
            plan={plan}
            answers={a}
            onEffect={(key, effect) => set({ effects: { ...a.effects, [key]: effect } })}
          />
        </details>
      )}
    </section>
  )
}

function Suggestions({ plan, answers, ask }: Props) {
  return suggestedAssumptions(plan, answers).map(({ hinge, options, inquiry }) => {
    const active = options.some((n) => !excluded(plan, answers, n))
    return (
      <details className="sky-overview-item" key={hinge.belief} name="assumption">
        <summary>
          <span>
            <strong>{nameOptions(hinge.belief, (i) => plan.options[i]?.title)}</strong>
            <span>Sky · {options.map((i) => plan.options[i]!.short).join(' · ')}</span>
          </span>
          <b>{active ? 'Not checked' : 'Set aside'}</b>
        </summary>
        <div className="sky-overview-body">
          {hinge.checkFirst && <p>{hinge.checkFirst.why}</p>}
          {hinge.sure && <p>{hinge.sure}</p>}
          <p>
            <strong>How to check</strong> · {hinge.todo || hinge.cost}
          </p>
          {active && (
            <div className="sky-guide-row">
              <Button variant="primary" onClick={() => ask(inquiry)}>
                Check with Sky
              </Button>
              <Button onClick={() => ask({ ...inquiry, kind: 'verification' }, true)}>Record evidence</Button>
              <Button onClick={() => ask({ ...inquiry, kind: 'prediction' }, true)}>Make a prediction</Button>
            </div>
          )}
        </div>
      </details>
    )
  })
}

function Assumptions(props: Props & { done: () => void }) {
  const { plan, answers: a, today, ask, set, done } = props
  const questions = plan.guide!.questions
  const title = (at: number) => plan.options[at]?.title
  return (
    <section className="sky-overview-section" id="decision-assumptions" tabIndex={-1}>
      <div className="sky-overview-heading">
        <h2>Assumptions and Evidence</h2>
        <button className="sky-wizard-link" onClick={() => ask()}>
          {questions.length ? 'Investigate another question' : 'Search my notebook'}
        </button>
      </div>
      <details className="sky-overview-add" key={questions.length} name="assumption">
        <summary>Add an assumption</summary>
        <AddAssumption {...props} />
      </details>
      {questions.map((q, at) => {
        const check = a.checks?.[at]
        const ready = checkReady(q, check)
        const pending = needsRelevance(q, check) || needsEstimate(q, check)
        const latest = check?.estimates.at(-1)
        const prediction = checkKind(q, check) === 'prediction'
        const next = !pending && followUp(q, check)
        const sources = q.sources.length
        const trackable = !!verification(plan, a, at)
        const status =
          trackable && q.research?.unread
            ? 'New evidence'
            : trackable && q.todo?.review
              ? 'To-do completed'
              : ready
                ? checkStatus(check)
                : needsEstimate(q, check)
                  ? 'Estimate odds'
                  : 'Review'
        return (
          <details className="sky-overview-item" data-check={at} key={at} name="assumption">
            <summary>
              <span>
                <strong>{q.mine ? q.belief : nameOptions(q.belief, title)}</strong>
                <span>
                  {q.mine ? 'Your assumption' : 'Sky'} ·{' '}
                  {q.option === null ? 'Whole decision' : plan.options[q.option]?.short}
                  {!pending && sources > 0 && ` · ${sources} ${sources === 1 ? 'source' : 'sources'}`}
                </span>
                {q.todo && trackable ? (
                  <span>
                    {q.todo.completed ? 'Completed' : 'To-do'} · {q.todo.task}
                  </span>
                ) : (
                  next && <span>To check · {next}</span>
                )}
                {!pending && !deferred(check) && check?.evidence && (
                  <span className="sky-overview-evidence">{check.evidence}</span>
                )}
              </span>
              <span className="sky-overview-odds">
                {prediction && latest && !pending && !deferred(check) && (
                  <>
                    <b>You {estimateLabel(latest.probability)}</b>
                    {latest.probability != null && q.probability != null && <span>Sky {q.probability}%</span>}
                  </>
                )}
                <b data-result={ready && !deferred(check) ? check?.result : undefined}>{status}</b>
              </span>
            </summary>
            <div className="sky-overview-body">
              <AssumptionStep
                question={q}
                trackable={trackable}
                followUp={(kind) => props.followUp(kind, at)}
                recheck={() => props.recheck(at)}
                today={today}
                optionTitle={title}
                check={check ?? { estimates: [] }}
                change={(edited) => set({ checks: { ...a.checks, [at]: edited } })}
              />
              <div className="sky-guide-row">
                <Button onClick={done}>Back to overview</Button>
                {!q.kind && !q.mine && check?.result === 'open' && (
                  <button className="sky-wizard-link" onClick={() => ask()}>
                    Ask Sky to break this down
                  </button>
                )}
              </div>
            </div>
          </details>
        )
      })}
      <Suggestions {...props} />
      {!questions.length && !suggestedAssumptions(plan, a).length && (
        <p className="sky-wizard-note">
          What has to be true for an option to work? Add a belief or ask Sky to look for one.
        </p>
      )}
    </section>
  )
}

function reveal(panel?: HTMLDetailsElement | null) {
  if (!panel) return
  panel.open = true
  panel.querySelector('summary')?.focus({ preventScroll: true })
  panel.scrollIntoView({ block: 'start' })
}

/** Opening an editor is local navigation. Only answers and explicit research requests change the run. */
export function DecisionOverview(props: Props) {
  const { plan, answers: a, inspect, go, ask, adding } = props
  const root = useRef<HTMLDivElement>(null)
  const priorities = useRef<HTMLDetailsElement>(null)
  const focus = overviewFocus(plan, a)
  const wants = orderedWants(plan, a)
  const first = wants.length === 1 || wants[0] === a.top ? plan.wants[wants[0] ?? -1] : undefined
  const timing = [
    a.urgency && `Urgency · ${a.urgency}`,
    a.reversibility && `To undo · ${a.reversibility}`,
    a.consequences && `Stakes · ${a.consequences}`,
  ].filter(Boolean)
  const count = plan.guide!.questions.length
  useLayoutEffect(() => {
    if (inspect !== undefined && inspect < count)
      reveal(root.current?.querySelector<HTMLDetailsElement>(`[data-check="${inspect}"]`))
  }, [inspect, count])
  const done = () => {
    root.current?.querySelectorAll<HTMLDetailsElement>('.sky-overview-item[open]').forEach((panel) => {
      panel.open = false
    })
    if (priorities.current) priorities.current.open = false
    root.current?.focus({ preventScroll: true })
    root.current?.scrollIntoView({ block: 'start' })
  }
  const action = () => {
    switch (focus.target) {
      case 'priorities':
        return reveal(priorities.current)
      case 'options':
        return go('options')
      case 'assumption':
        return reveal(root.current?.querySelector<HTMLDetailsElement>(`[data-check="${focus.at}"]`))
      case 'research':
        return ask(focus.inquiry)
      case 'assessment':
        return go('answer')
      case 'forecast':
        return reveal(root.current?.querySelector<HTMLDetailsElement>(`[data-option="${focus.at}"]`))
      case 'decide':
        return go('call')
    }
  }
  const label = {
    priorities: 'Set priorities',
    options: 'Change options',
    assumption: 'Review assumption',
    research: 'Investigate with Sky',
    assessment: 'Review assessment',
    forecast: 'Review outcomes',
    decide: 'Make my assessment',
  }[focus.target]
  return (
    <div className="sky-overview" ref={root} tabIndex={-1}>
      <section className="sky-overview-next">
        <div className="sky-guide-label">{focus.label}</div>
        <h2>{focus.title}</h2>
        <p>{focus.reason}</p>
        <div className="sky-guide-row">
          <Button variant="primary" disabled={!!adding} onClick={action}>
            {label}
          </Button>
          {focus.canDecide && focus.target !== 'decide' && focus.target !== 'assessment' && (
            <button className="sky-wizard-link" disabled={!!adding} onClick={() => go('call')}>
              Make my assessment
            </button>
          )}
        </div>
      </section>
      <details className="sky-overview-priorities" ref={priorities} open={adding?.kind === 'want' || undefined}>
        <summary>
          <span>
            <strong>Priorities and Tradeoffs</strong>
            {first && <span>{first.title}</span>}
            {a.sacrifice && <span>Willing to give up · {a.sacrifice}</span>}
            {timing.length > 0 && <span>{timing.join('  /  ')}</span>}
          </span>
          <b>Edit</b>
        </summary>
        <div className="sky-overview-body">
          <details open={!wants.length || adding?.kind === 'want' || undefined}>
            <summary>Review priorities · {wants.length} selected</summary>
            <DecidingStep {...props} screen="wants" />
          </details>
          {wants.length > 1 && <DecidingStep {...props} screen="top" />}
          <Tradeoffs {...props} />
          <Button disabled={!!adding} onClick={done}>
            Back to overview
          </Button>
        </div>
      </details>
      <Alternatives {...props} />
      <Assumptions {...props} done={done} />
    </div>
  )
}
