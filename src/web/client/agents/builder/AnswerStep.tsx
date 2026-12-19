import { Fragment } from 'react'
import { maxExchanges } from '#lib/agents/interview.ts'
import { answer, choose, revisionQuestion, type Draft, type Turn } from './brief.ts'

function Message({ text, label, edit }: { text: string; label?: string; edit?: () => void }) {
  return (
    <div className="sky-turn sky-turn-user">
      <div className="sky-question">
        {edit && (
          <button className="builder-link" aria-label={label} onClick={edit}>
            Change
          </button>
        )}
        <div className="sky-bubble">
          <div className="sky-bubble-text">{text}</div>
        </div>
      </div>
    </div>
  )
}

export function AnswerStep({
  draft,
  count,
  busy,
  pending,
  change,
  send,
  edit,
}: {
  draft: Draft
  count: number
  busy: boolean
  pending: boolean
  change: (next: Turn) => void
  send: (choice: string) => void
  edit: (step: number | 'outcome') => void
}) {
  return (
    <div className="sky-chat-transcript">
      <Message text={draft.outcome.trim()} label="Change description" edit={busy ? undefined : () => edit('outcome')} />
      {draft.turns.slice(0, count).map((turn, i) => {
        const { reply, selected } = turn
        const current = i === count - 1 && !pending
        const question = reply.question || (i < maxExchanges ? revisionQuestion : '')
        return (
          <Fragment key={i}>
            <div className="sky-turn">
              <div className="sky-who">sky</div>
              <div className="sky-body">
                {reply.reflection} {current ? <h1>{question}</h1> : question}
              </div>
              {current &&
                reply.choices.length > 0 &&
                (reply.multiple || !turn.text.trim() || reply.choices.includes(turn.text)) && (
                  <>
                    {reply.multiple && <small>Choose any that apply, then send.</small>}
                    <div className="builder-answers" role="group" aria-label="Suggested answers">
                      {reply.choices.map((choice) => (
                        <button
                          key={choice}
                          disabled={busy}
                          aria-pressed={reply.multiple ? selected.includes(choice) : undefined}
                          onClick={() =>
                            reply.multiple ? change({ ...turn, selected: choose(turn, choice) }) : send(choice)
                          }
                        >
                          {reply.multiple && <span aria-hidden="true">{selected.includes(choice) ? '✓' : ''}</span>}
                          {choice}
                        </button>
                      ))}
                    </div>
                  </>
                )}
            </div>
            {!current && (
              <Message text={answer(turn)} label={'Change answer ' + (i + 1)} edit={busy ? undefined : () => edit(i)} />
            )}
          </Fragment>
        )
      })}
    </div>
  )
}
