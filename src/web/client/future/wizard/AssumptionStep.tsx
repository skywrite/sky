import { Button } from '@mantine/core'
import { useState } from 'react'
import {
  CHECK_KINDS,
  CHECK_LABEL,
  OPEN_RELEVANCE,
  RELEVANCE,
  RELEVANCE_LABEL,
  checkKind,
  deferred,
  estimateLabel,
  followUp as nextCheck,
  hasTimingConstraint,
  nameOptions,
  relevanceQuestion,
  type Check,
  type Estimate,
  type Question,
  type Relevance,
} from '#lib/decisionWizard/guidance.ts'
import { BANDS } from '#lib/decisionWizard/plan.ts'
import { ObjectHistory } from '../../conversation/ObjectHistory.tsx'
import { EvidenceLinks } from '../EvidenceLinks.tsx'
import { Chips } from './Chips.tsx'
import { Choices } from './Choices.tsx'

function EstimateForm({ onSave, revise }: { onSave: (value: Estimate) => void; revise: boolean }) {
  const [value, setValue] = useState<Estimate['probability'] | 'exact' | undefined>()
  const [exact, setExact] = useState('')
  const [why, setWhy] = useState('')
  const valid =
    value !== undefined &&
    (value !== 'exact' || (exact !== '' && Number.isInteger(+exact) && +exact >= 0 && +exact <= 100))
  return (
    <>
      <h3 className="sky-wizard-ask">{revise ? 'What’s your estimate now?' : 'How likely is this outcome?'}</h3>
      <div className="sky-guide-bands" role="radiogroup" aria-label="Your estimate">
        {BANDS.map((band, n) => (
          <button key={band} type="button" role="radio" aria-checked={value === band} onClick={() => setValue(band)}>
            <strong>{['Very unlikely', 'Unlikely', 'Even odds', 'Likely', 'Very likely'][n]}</strong>
            {band}
          </button>
        ))}
      </div>
      <div className="sky-guide-row">
        <button type="button" className="sky-wizard-link" aria-pressed={value === null} onClick={() => setValue(null)}>
          I’m unsure
        </button>
        <button
          type="button"
          className="sky-wizard-link"
          aria-pressed={value === 'exact'}
          onClick={() => setValue('exact')}
        >
          Exact %
        </button>
        {value === 'exact' && (
          <input
            aria-label="Exact percentage"
            type="number"
            inputMode="numeric"
            min="0"
            max="100"
            value={exact}
            onChange={(e) => setExact(e.currentTarget.value)}
          />
        )}
      </div>
      <details open={revise || undefined}>
        <summary>{revise ? 'What changed your mind?' : 'Add your reason'}</summary>
        <textarea
          aria-label="Reason for estimate"
          value={why}
          maxLength={2000}
          rows={2}
          placeholder="What are you basing this on?"
          onChange={(e) => setWhy(e.currentTarget.value)}
        />
      </details>
      <Button
        variant="primary"
        disabled={!valid}
        onClick={() => {
          if (value !== undefined && valid) onSave({ probability: value === 'exact' ? +exact : value, why: why.trim() })
        }}
      >
        {revise ? 'Save revision' : value === null ? 'See what Sky found' : 'Save estimate and see evidence'}
      </Button>
    </>
  )
}

type Props = {
  question: Question
  check: Check
  change: (check: Check) => void
  today: string
  trackable: boolean
  followUp: (kind: 'todo' | 'reviewed') => void
  recheck: () => void
  optionTitle: (at: number) => string | undefined
}

function FollowUp({ question: q, check, change }: Pick<Props, 'question' | 'check' | 'change'>) {
  return (
    <label className="sky-guide-field">
      What would settle this?
      <textarea
        rows={2}
        maxLength={2000}
        value={check.followUp ?? q.nextStep ?? ''}
        placeholder="Name a source to check or someone to ask."
        onChange={(e) => change({ ...check, followUp: e.currentTarget.value })}
      />
    </label>
  )
}

function Verification({
  question: q,
  check,
  today,
  followUp,
  recheck,
}: Pick<Props, 'question' | 'check' | 'today' | 'followUp' | 'recheck'>) {
  const todo = q.todo
  const day = todo?.completed ?? todo?.day
  return (
    <div className="sky-verification">
      {todo && day ? (
        <p role="status">
          <a className="sky-wizard-link" href={'/' + day}>
            {todo.completed ? 'Completed' : 'Added to'} {day === today ? (todo.completed ? 'today' : 'Today') : day}
          </a>
          {' · '}
          {todo.task}
        </p>
      ) : null}
      <div className="sky-guide-row">
        {!todo && (
          <Button disabled={!nextCheck(q, check)} onClick={() => followUp('todo')}>
            Add to Today
          </Button>
        )}
        <Button onClick={recheck}>{q.research ? 'Check again' : 'Check notebook'}</Button>
      </div>
      {!todo?.completed && (
        <p className="sky-wizard-note">
          {todo
            ? 'Sky checks for new evidence during Day Review and when you complete this to-do.'
            : 'Add a to-do to have Sky check for evidence during Day Review and when you complete it.'}
        </p>
      )}
    </div>
  )
}

export function AssumptionStep({
  question: q,
  check,
  change,
  today,
  optionTitle,
  trackable,
  followUp,
  recheck,
}: Props) {
  const [editing, setEditing] = useState(false)
  const relevance = relevanceQuestion(q, check)
  const kind = checkKind(q, check)
  const unread = trackable ? (q.research?.unread ?? 0) : 0
  const prediction = kind === 'prediction'
  const legacy = !q.kind && !q.mine
  const option = q.option === null ? undefined : optionTitle(q.option)
  const latest = check.estimates.at(-1)
  const compare = latest?.probability != null && q.probability !== null
  const revise = (estimate: Estimate) => {
    change({ ...check, estimates: [...check.estimates, estimate], result: check.result ?? 'open' })
    setEditing(false)
  }
  const claim = q.mine ? q.belief : nameOptions(q.belief, optionTitle)
  const original = legacy && (
    <details>
      <summary>Original Analysis</summary>
      <p>{claim}</p>
      <p>{nameOptions(q.impact, optionTitle)}</p>
      <p>{nameOptions(q.question, optionTitle)}</p>
    </details>
  )
  if (relevance && !check.relevance) {
    return (
      <>
        <div className="sky-guide-label">What changes the decision?</div>
        <h2>{relevance}</h2>
        {legacy && !hasTimingConstraint(q) && <p className="sky-wizard-lede">{claim}</p>}
        <Choices
          label="Effect on the decision"
          picked={[]}
          items={RELEVANCE.map((id) => ({ id, title: RELEVANCE_LABEL[id] }))}
          onPick={(id) => change({ ...check, relevance: id as Relevance, exclude: false })}
        />
        {original || (
          <details>
            <summary>What Sky wants to check</summary>
            <p>{claim}</p>
            <p>{q.impact}</p>
          </details>
        )}
      </>
    )
  }
  const reconsider = relevance && check.relevance && (
    <p className="sky-wizard-note">
      {RELEVANCE_LABEL[check.relevance]} ·{' '}
      <button type="button" className="sky-wizard-link" onClick={() => change({ ...check, relevance: undefined })}>
        Change answer
      </button>
    </p>
  )
  if (deferred(check)) {
    const execution = check.relevance === 'execution'
    return (
      <>
        <div className="sky-guide-label">What changes the decision?</div>
        <h2>{execution ? 'Keep this for implementation' : 'Set this question aside'}</h2>
        {reconsider}
        <p className="sky-wizard-lede">
          {execution
            ? 'Sky will keep this as a follow-up for when you act. You can keep weighing the options now.'
            : 'Sky will leave this out of the comparison. You can revisit it in Assumptions and Evidence.'}
        </p>
        {execution && <FollowUp question={q} check={check} change={change} />}
        {original || (
          <details>
            <summary>Question set aside</summary>
            <p>{claim}</p>
          </details>
        )}
      </>
    )
  }
  const heading = prediction || q.mine ? claim : legacy ? 'What can you confirm?' : q.question
  return (
    <>
      <div className="sky-guide-label">{CHECK_LABEL[kind]}</div>
      <h2>{heading}</h2>
      {reconsider}
      {option && <p className="sky-wizard-note">This matters for “{option}”.</p>}
      {legacy && !prediction && (
        <p className="sky-wizard-lede">
          This earlier assumption may involve several separate claims. Record what you can verify and leave the rest
          open.
        </p>
      )}
      {!legacy && q.impact && <p className="sky-wizard-lede">{q.impact}</p>}
      {!prediction && !q.mine && (
        <p className="sky-guide-claim">
          <b>Assumption to check</b> · {claim}
        </p>
      )}
      {prediction && (!latest || editing) ? (
        <>
          <EstimateForm onSave={revise} revise={!!latest} />
          {editing && <Button onClick={() => setEditing(false)}>Cancel</Button>}
        </>
      ) : (
        <>
          {prediction && latest && (
            <ObjectHistory
              kind="decision"
              id="estimate"
              summary="Earlier estimates"
              snapshots={check.estimates.slice(0, -1).map((estimate, index) => (
                <p className="sky-wizard-note">
                  {index ? 'Revision ' + index : 'Initial estimate'} · {estimateLabel(estimate.probability)}
                  {estimate.why && ' · ' + estimate.why}
                </p>
              ))}
            >
              <div className="sky-guide-row sky-guide-estimates">
                <span>
                  You <b>{estimateLabel(latest.probability)}</b>
                </span>
                {compare && (
                  <span>
                    Sky <b>{q.probability}%</b>
                  </span>
                )}
                <button className="sky-wizard-link" onClick={() => setEditing(true)}>
                  Revise estimate
                </button>
              </div>
              {latest.why && <p className="sky-wizard-note">“{latest.why}”</p>}
              {compare && q.basis && <p className="sky-wizard-note">{nameOptions(q.basis, optionTitle)}</p>}
            </ObjectHistory>
          )}
          {unread > 0 && (
            <>
              <h3 className="sky-wizard-ask">New Evidence</h3>
              <EvidenceLinks today={today} sources={q.sources.slice(0, unread)} />
            </>
          )}
          {trackable && q.research?.added === 0 && (
            <p className="sky-wizard-note" role="status">
              Sky found no new sources {q.research.day === today ? 'today' : 'on ' + q.research.day}. You can still
              record what you learned.
            </p>
          )}
          {trackable && (unread > 0 || q.todo?.review) && (
            <div className="sky-guide-row">
              <button className="sky-wizard-link" onClick={() => followUp('reviewed')}>
                Mark as reviewed and keep open
              </button>
            </div>
          )}
          {q.sources.length > unread && (
            <h3 className="sky-wizard-ask">{unread ? 'Earlier Evidence' : 'From Your Notebook'}</h3>
          )}
          {!legacy && q.finding && <p className="sky-wizard-lede">{q.finding}</p>}
          <EvidenceLinks today={today} sources={q.sources.slice(unread)} />
          {prediction && !legacy && <h3 className="sky-wizard-ask">{q.question}</h3>}
          {prediction && !legacy && q.suggestions.length > 0 && (
            <div className="sky-guide-suggestions">
              {q.suggestions.map((suggestion, n) => (
                <button type="button" key={n} onClick={() => change({ ...check, evidence: suggestion })}>
                  {suggestion}
                </button>
              ))}
            </div>
          )}
          {trackable && (
            <>
              {!q.todo && <FollowUp question={q} check={check} change={change} />}
              <Verification question={q} check={check} today={today} followUp={followUp} recheck={recheck} />
              {q.todo && (
                <details>
                  <summary>Update the follow-up note</summary>
                  <FollowUp question={q} check={check} change={change} />
                  <p className="sky-wizard-note">
                    This updates the decision. The linked to-do keeps its original wording.
                  </p>
                </details>
              )}
            </>
          )}
          <label className="sky-guide-field">
            {prediction ? 'Your evidence or answer' : 'What have you verified, and where?'}
            <textarea
              value={check.evidence ?? ''}
              rows={2}
              maxLength={2000}
              placeholder={prediction ? 'Add context if you have it.' : 'Leave blank if you still need to check.'}
              onChange={(e) => change({ ...check, evidence: e.currentTarget.value })}
            />
          </label>
          {!prediction && q.sources.length === 1 && !check.evidence?.trim() && (
            <button
              type="button"
              className="sky-wizard-link"
              onClick={() => change({ ...check, evidence: q.sources[0]!.quote })}
            >
              Use the quoted passage
            </button>
          )}
          <p className="sky-wizard-group">Where does that leave this assumption?</p>
          <Chips
            label="Assumption status"
            labels={['Confirmed', 'Ruled out', 'Still open']}
            picked={check.result ? [['confirmed', 'refuted', 'open'].indexOf(check.result)] : []}
            onPick={(n) => change({ ...check, result: (['confirmed', 'refuted', 'open'] as const)[n], exclude: false })}
          />

          {!prediction && check.result === 'open' && !relevance && (
            <>
              <p className="sky-wizard-group">{OPEN_RELEVANCE}</p>
              <Chips
                label={OPEN_RELEVANCE}
                labels={RELEVANCE.map((id) => RELEVANCE_LABEL[id])}
                picked={[]}
                onPick={(n) => change({ ...check, relevance: RELEVANCE[n] })}
              />
            </>
          )}
          {check.result && check.result !== 'open' && !check.evidence?.trim() && (
            <p className="sky-wizard-note">Add the evidence above to record this finding.</p>
          )}
          {option && check.result === 'refuted' && (
            <label className="sky-guide-toggle">
              <input
                type="checkbox"
                checked={!!check.exclude}
                onChange={(e) => change({ ...check, exclude: e.target.checked })}
              />
              Set aside “{option}” because it depends on this.
            </label>
          )}
        </>
      )}
      {original}
      {!latest && (
        <details>
          <summary>Change how to check this</summary>
          <Chips
            label="How to check"
            labels={CHECK_KINDS.map((k) => CHECK_LABEL[k])}
            picked={[CHECK_KINDS.indexOf(kind)]}
            onPick={(i) => change({ ...check, kind: CHECK_KINDS[i] })}
          />
        </details>
      )}
    </>
  )
}
