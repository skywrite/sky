import { Button } from '@mantine/core'
import { useState, type ReactNode } from 'react'
import type { DecidingAnswers } from '#lib/decisionWizard/answers.ts'
import {
  CHECK_KINDS,
  CHECK_LABEL,
  RELEVANCE_LABEL,
  checkKind,
  checkStatus,
  checkReady,
  deferred,
  eligible,
  estimateLabel,
  excluded,
  followUp,
  selected,
  type CheckKind,
  type Inquiry,
} from '#lib/decisionWizard/guidance.ts'
import { BANDS, type Band, type DecidingPlan } from '#lib/decisionWizard/plan.ts'
import { READINESS_LABEL, type Readiness } from '#lib/decisionWizard/readiness.ts'
import { finalCall } from '#lib/decisionWizard/screens.ts'
import { AssumptionStep } from './AssumptionStep.tsx'
import { Chips } from './Chips.tsx'
import { Choices } from './Choices.tsx'
import { CompareGrid } from './CompareGrid.tsx'
import { OddsScale } from './OddsScale.tsx'

type Props = {
  plan: DecidingPlan
  answers: DecidingAnswers
  set: (patch: Partial<DecidingAnswers>) => void
  screen: string
  today: string
  ask: (inquiry?: Inquiry, manual?: boolean) => void
  go: (id: string) => void
  ready: boolean
  readiness?: Readiness
  children: ReactNode
}

function AddAssumption({ plan, answers, ask }: Pick<Props, 'plan' | 'answers' | 'ask'>) {
  const [belief, write] = useState('')
  const [option, choose] = useState('')
  const [impact, explain] = useState('')
  const [kind, setKind] = useState<CheckKind | ''>('')
  const value = { belief, impact, kind: kind || undefined, option: option === '' ? null : Number(option) }
  return (
    <details className="sky-guide-add">
      <summary>Add an assumption</summary>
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
    </details>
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
  const priority = plan.wants[a.top ?? a.wants?.[0] ?? -1]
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
        <summary>Timing, reversibility and consequences</summary>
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

function ReadinessNote({ status, current, go }: { status: Readiness; current: number; go: Props['go'] }) {
  const waiting = status.state === 'waiting'
  return (
    <div className="sky-guide-readiness" data-state={status.state} role="status">
      <strong>{READINESS_LABEL[status.state]}</strong>
      {status.state === 'ready' ? (
        <p>You can weigh the options with the evidence you have.</p>
      ) : (
        <>
          {current !== status.at && <p>{status.belief}</p>}
          {(!waiting || current !== status.at) && <p>{status.next}</p>}
          {waiting ? (
            <p>Verify this before asking Frontier.</p>
          ) : (
            <p>If the answer is worth the delay, check now. You can also decide with this uncertainty.</p>
          )}
          {current !== status.at && !waiting && (
            <button type="button" className="sky-wizard-link" onClick={() => go(`check:${status.at}`)}>
              Review this assumption
            </button>
          )}
        </>
      )}
    </div>
  )
}

function Forecast({ answers: a, plan, set, go }: Pick<Props, 'answers' | 'plan' | 'set' | 'go'>) {
  const options = eligible(plan, a)
  const missing = selected(plan, a).filter((n) => excluded(plan, a, n))
  return (
    <>
      <h2>{options.length ? 'What do you expect to happen?' : 'Every option has a blocker.'}</h2>
      {missing.map((n) => (
        <p className="sky-wizard-note" key={n}>
          Set aside “{plan.options[n]!.title}” because a required assumption was ruled out.
        </p>
      ))}
      {options.length === 0 ? (
        <p className="sky-wizard-lede">
          Revisit an assumption below or{' '}
          <button className="sky-wizard-link" onClick={() => go('options')}>
            change your options
          </button>
          .
        </p>
      ) : (
        <p className="sky-wizard-lede">
          Estimate each outcome you can. Sky’s initial estimate appears after yours. You can leave the odds open.
        </p>
      )}
      {options.map((n) => {
        const option = plan.options[n]!
        const mine = a.odds?.[n]
        return (
          <div className="sky-guide-option" key={n}>
            <h3>{option.title}</h3>
            <p>{option.question || option.outcomes[0]?.text}</p>
            <OddsScale
              label={option.title}
              mine={mine}
              sky={option.odds}
              onPick={(value) => set({ odds: { ...a.odds, [n]: value } })}
            />
            {mine !== undefined && (
              <>
                <p className="sky-wizard-note">{option.oddsWhy}</p>
                {Math.abs(mine - option.odds) >= 2 && (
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
            <details>
              <summary>Outcomes and risks</summary>
              {option.outcomes.map((o, j) => (
                <p key={j}>{o.text}</p>
              ))}
              <p>{option.against}</p>
              {option.outside && <p>{option.outside}</p>}
            </details>
          </div>
        )
      })}
    </>
  )
}

function Provisional({ answers: a, plan, set, go }: Pick<Props, 'answers' | 'plan' | 'set' | 'go'>) {
  const options = eligible(plan, a)
  const priority = plan.wants[a.top ?? a.wants?.[0] ?? -1]
  return (
    <>
      <h2>What would you do now?</h2>
      <p className="sky-wizard-lede">
        {priority && `Your priority is “${priority.title}”. `}Pick the best remaining option. Frontier will assess the
        evidence independently before you commit.
      </p>
      {plan.guide?.questions.map((q, n) => {
        const check = a.checks?.[n]
        if (deferred(check) || !check?.exclude) return null
        return (
          <p className="sky-wizard-note" key={n}>
            Set aside “{plan.options[q.option ?? -1]?.title}”{' · '}
            {q.belief} {followUp(q, check)}{' '}
            <button className="sky-wizard-link" onClick={() => go(`check:${n}`)}>
              Review evidence
            </button>
          </p>
        )
      })}
      {options.length > 1 && (
        <details>
          <summary>Compare against your priorities</summary>
          <p className="sky-wizard-note">Select a cell to correct Sky’s assessment. Frontier will use your edits.</p>
          <CompareGrid
            plan={plan}
            answers={a}
            onEffect={(key, effect) => set({ effects: { ...a.effects, [key]: effect } })}
          />
        </details>
      )}
      <Choices
        label="Your assessment"
        items={options.map((n) => {
          const o = plan.options[n]!
          const mine = a.odds?.[n]
          return {
            id: String(n),
            title: o.title,
            why: o.why,
            tag: mine === undefined ? undefined : `You ${BANDS[mine]} · Sky ${BANDS[o.odds]}`,
          }
        })}
        picked={a.call === undefined ? [] : [String(a.call)]}
        onPick={(id) => set({ call: +id, final: undefined })}
      />
      <button className="sky-wizard-link" onClick={() => go('options')}>
        Change options
      </button>
    </>
  )
}

function Assessment({ answers: a, plan, set, go }: Pick<Props, 'answers' | 'plan' | 'set' | 'go'>) {
  const advice = plan.guide?.assessment
  if (!advice || a.call === undefined)
    return (
      <>
        <h2>The evidence has changed.</h2>
        <Button onClick={() => go('call')}>Reassess the options</Button>
      </>
    )
  const same = advice.pick === a.call
  const pick = plan.options[advice.pick]!
  return (
    <>
      <h2>{same ? 'You and Sky agree' : 'Sky recommends a different option'}</h2>
      <p className="sky-wizard-lede">
        <strong>{pick.title}</strong> · {advice.why}
      </p>
      <h3 className="sky-wizard-ask">The strongest case against it</h3>
      <p>{advice.risk}</p>
      <h3 className="sky-wizard-ask">What could change this</h3>
      <p>{advice.reconsider}</p>
      <Choices
        label="Final decision"
        items={[
          { id: 'keep', title: plan.options[a.call]!.title, tag: 'Your assessment' },
          ...(same ? [] : [{ id: 'switch', title: pick.title, tag: 'Sky’s assessment' }]),
        ]}
        picked={a.final ? [a.final] : []}
        onPick={(id) => set({ final: id as 'keep' | 'switch', ...(a.final !== id ? { sure: undefined } : {}) })}
      />
      <button className="sky-wizard-link" onClick={() => go('call')}>
        Review alternatives
      </button>
    </>
  )
}

function Confirmation({ answers: a, plan, set, today }: Pick<Props, 'answers' | 'plan' | 'set' | 'today'>) {
  const call = finalCall(plan, a)
  if (call === undefined || !plan.options[call]) return null
  const option = plan.options[call]!
  const steps = a.firstStep?.[call]
  const expectation = a.expect?.[call] ?? ''
  return (
    <>
      <h2>{option.title}</h2>
      <p className="sky-wizard-lede">{steps ? `First action · ${steps}` : 'No separate first action planned.'}</p>
      <label className="sky-guide-field">
        What tipped the balance?
        <textarea
          rows={2}
          maxLength={2000}
          value={a.reason ?? ''}
          onChange={(e) => set({ reason: e.currentTarget.value })}
        />
      </label>
      <label className="sky-guide-field">
        What result will you look for?
        <textarea
          rows={2}
          maxLength={2000}
          placeholder="A checkable outcome"
          value={expectation}
          onChange={(e) => set({ expect: { ...a.expect, [call]: e.currentTarget.value }, sure: undefined })}
        />
      </label>
      <div className="sky-guide-suggestions">
        {option.expect.map((value, n) => (
          <button key={n} onClick={() => set({ expect: { ...a.expect, [call]: value }, sure: undefined })}>
            {value}
          </button>
        ))}
      </div>
      {expectation && (
        <>
          <p className="sky-wizard-group">How likely is that?</p>
          <Chips
            label="Likelihood"
            labels={[...BANDS]}
            picked={a.sure === undefined ? [] : [a.sure]}
            onPick={(n) => set({ sure: n as Band })}
          />
        </>
      )}
      <details>
        <summary>What could go wrong, and when would you reconsider?</summary>
        {(['wrong', 'rules'] as const).map((key) => {
          const selected = a[key]?.[call] ?? []
          const items = key === 'wrong' ? [...option.wrongMine, ...option.wrongLuck] : option.rules
          const update = (values: string[]) => set({ [key]: { ...a[key], [call]: values } })
          const label = key === 'wrong' ? 'What could cause this to fail?' : 'What would make you change course?'
          return (
            <div key={key}>
              <p className="sky-wizard-group">{label}</p>
              <Choices
                multi
                label={label}
                items={[...new Set([...items, ...selected])].map((title) => ({ id: title, title }))}
                picked={selected}
                onPick={(text) =>
                  update(selected.includes(text) ? selected.filter((v) => v !== text) : [...selected, text])
                }
                other={{
                  label: 'Something else…',
                  hint: label,
                  onUse: (text) => update([...new Set([...selected, text])]),
                }}
              />
            </div>
          )
        })}
      </details>
      <div className="sky-guide-fields">
        <label className="sky-guide-field">
          When you decided
          <input
            type="datetime-local"
            max={`${today}T23:59`}
            value={a.decidedAt?.replace(' ', 'T') ?? ''}
            onChange={(e) => set({ decidedAt: e.currentTarget.value.replace('T', ' ') || undefined })}
          />
          <small>Leave blank for now.</small>
        </label>
        <label className="sky-guide-field">
          Look back on
          <input
            type="date"
            min={today}
            value={a.look?.[0] ?? ''}
            onChange={(e) => set({ look: e.currentTarget.value ? [e.currentTarget.value] : [] })}
          />
          <small>Adds a to-do on that date.</small>
        </label>
      </div>
      <label className="sky-guide-toggle">
        <input type="checkbox" checked={!!a.force} onChange={(e) => set({ force: e.currentTarget.checked })} />
        Keep this decision in force
      </label>
      <p className="sky-wizard-note">Your first instinct stays sealed until this decision is recorded.</p>
    </>
  )
}

export function GuidedStep(props: Props) {
  const { plan, answers: a, set, screen, today, ready, readiness, ask, go, children } = props
  const guide = plan.guide
  if (!guide) return children
  const index = screen.startsWith('check:') ? Number(screen.slice(6)) : -1
  const q = guide.questions[index]
  const last = index === guide.questions.length - 1
  const notice = readiness && <ReadinessNote status={readiness} current={index} go={go} />
  const later = screen === 'forecast' || screen === 'call' || screen === 'answer'
  const investigate = (ready && (q || screen === 'trade')) || later
  const action =
    screen === 'instinct' ? (
      <>
        <h2>If you had to decide right now, what would you do?</h2>
        <p className="sky-wizard-lede">
          Your first instinct is kept out of Sky’s analysis. You’ll see it again after you decide.
        </p>
        {a.sealed ? (
          <p className="sky-wizard-group">First instinct sealed</p>
        ) : (
          <Choices
            label="First instinct"
            items={[
              ...selected(plan, a).map((n) => ({ id: String(n), title: plan.options[n]!.title })),
              { id: 'skip', title: 'I’m unsure' },
            ]}
            picked={a.instinct === undefined ? [] : [a.instinct === null ? 'skip' : String(a.instinct)]}
            onPick={(id) => set({ instinct: id === 'skip' ? null : +id })}
          />
        )}
      </>
    ) : screen === 'trade' ? (
      <Tradeoffs {...props} />
    ) : q ? (
      <AssumptionStep
        key={index}
        question={q}
        today={today}
        optionTitle={(at) => plan.options[at]?.title}
        check={a.checks?.[index] ?? { estimates: [] }}
        change={(check) => set({ checks: { ...a.checks, [index]: check } })}
      />
    ) : screen === 'forecast' ? (
      <Forecast {...props} />
    ) : screen === 'call' ? (
      <Provisional {...props} />
    ) : screen === 'answer' ? (
      <Assessment {...props} />
    ) : screen === 'record' ? (
      <Confirmation {...props} />
    ) : (
      children
    )
  return (
    <>
      {!q && notice}
      {!q && (
        <div className="sky-guide-label">
          {screen === 'answer'
            ? 'Frontier assessment'
            : screen === 'record'
              ? 'Mark as decided'
              : screen === 'options'
                ? guide.format === 'binary'
                  ? 'Yes or no'
                  : 'Compare alternatives'
                : screen === 'call'
                  ? 'Your assessment'
                  : screen === 'forecast'
                    ? 'Forecast the outcome'
                    : 'Next step'}
        </div>
      )}
      {action}
      {q && notice}
      {investigate && (
        <div className="sky-guide-more">
          {q && deferred(a.checks?.[index]) && last && readiness?.state !== 'waiting' && (
            <button className="sky-wizard-link" onClick={() => go('forecast')}>
              Review outcomes
            </button>
          )}
          {screen !== 'trade' && ready && !deferred(a.checks?.[index]) && (
            <button className="sky-wizard-link" onClick={() => ask()}>
              {q && !q.kind && !q.mine && a.checks?.[index]?.result === 'open'
                ? 'Ask Sky to break this down'
                : 'Investigate another question'}
            </button>
          )}
          <AddAssumption {...props} />
        </div>
      )}
      {guide.questions.length > 0 && (
        <details className="sky-guide-history">
          <summary>Assumptions and evidence · {guide.questions.length}</summary>
          {guide.questions.map((item, n) => {
            const check = a.checks?.[n]
            return (
              <div className="sky-guide-history-row" key={n}>
                <button className="sky-wizard-link" onClick={() => go(`check:${n}`)}>
                  {item.belief}
                </button>
                <p>
                  {item.mine ? 'You added this' : 'Sky suggested this'} · {CHECK_LABEL[checkKind(item, check)]} ·{' '}
                  {checkStatus(check)}
                </p>
                {check?.relevance && <p>{RELEVANCE_LABEL[check.relevance]}</p>}
                {checkReady(item, check) && followUp(item, check) && <p>To check · {followUp(item, check)}</p>}
                {check?.estimates.map((e, j) => (
                  <p key={j}>
                    {j ? 'Revised' : 'Initial estimate'} · {estimateLabel(e.probability)} {e.why}
                  </p>
                ))}
                {check?.evidence && <p>{check.evidence}</p>}
              </div>
            )
          })}
        </details>
      )}
    </>
  )
}
