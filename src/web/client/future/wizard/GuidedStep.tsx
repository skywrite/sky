import { Button } from '@mantine/core'
import { deferred, eligible, followUp, selected } from '#lib/decisionWizard/guidance.ts'
import { BANDS, type Band } from '#lib/decisionWizard/plan.ts'
import { finalCall } from '#lib/decisionWizard/screens.ts'
import { Chips } from './Chips.tsx'
import { Choices } from './Choices.tsx'
import { CompareGrid } from './CompareGrid.tsx'
import { DecidingStep, type DecidingStepProps } from './DecidingStep.tsx'

type Props = DecidingStepProps & { go: (id: string) => void }

function Provisional({ answers: a, plan, set, go }: Pick<Props, 'answers' | 'plan' | 'set' | 'go'>) {
  const options = eligible(plan, a)
  const priority = plan.wants[(a.wants?.length === 1 ? a.wants[0] : a.top) ?? -1]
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
            <button className="sky-wizard-link" onClick={() => go('overview')}>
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
  const { plan, answers: a, set, screen } = props
  const guide = plan.guide
  if (!guide) return <DecidingStep {...props} />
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
    ) : screen === 'call' ? (
      <Provisional {...props} />
    ) : screen === 'answer' ? (
      <Assessment {...props} />
    ) : screen === 'record' ? (
      <Confirmation {...props} />
    ) : (
      <DecidingStep {...props} />
    )
  return (
    <>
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
                : 'Next step'}
      </div>
      {action}
    </>
  )
}
