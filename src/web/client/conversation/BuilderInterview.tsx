import type { ReactNode } from 'react'
import { ObjectHistory } from './ObjectHistory.tsx'

type Message = { text: ReactNode; label: string; edit: () => void }
type Exchange = { prompt: ReactNode; answer: ReactNode; edit: () => void }
type Question = {
  prompt: string
  context?: ReactNode
  choices: { value: string; label: string }[]
  multiple?: boolean
  selected: string[]
  choose: (value: string) => void
}

function Answer({ text, label, edit, disabled }: Message & { disabled: boolean }) {
  return (
    <div className="sky-turn sky-turn-user">
      <div className="sky-question">
        <button type="button" className="builder-link" aria-label={label} disabled={disabled} onClick={edit}>
          Change
        </button>
        <div className="sky-bubble">
          <div className="sky-bubble-text">{text}</div>
        </div>
      </div>
    </div>
  )
}

/** The builder decides what an answer does, including whether choosing a single option submits it. */
export function BuilderInterview({
  kind,
  request,
  exchanges,
  question,
  disabled,
  children,
}: {
  kind: 'agent' | 'project' | 'automation'
  request: Message
  exchanges: Exchange[]
  question?: Question
  disabled: boolean
  children?: ReactNode
}) {
  return (
    <div className="sky-chat-transcript">
      <Answer {...request} disabled={disabled} />
      <ObjectHistory
        kind={kind}
        id="interview"
        snapshots={exchanges.map(({ prompt, answer, edit }, i) => (
          <>
            <div className="sky-turn">
              <div className="sky-who">sky</div>
              <div className="sky-body">{prompt}</div>
            </div>
            <Answer disabled={disabled} label={'Change answer ' + (i + 1)} text={answer} edit={edit} />
          </>
        ))}
      >
        {question && (
          <div className="sky-turn">
            <div className="sky-who">sky</div>
            <div className="sky-body">
              {question.context}
              <h1>{question.prompt}</h1>
            </div>
            {question.choices.length > 0 && (
              <div
                className="builder-answers"
                data-multiple={!!question.multiple}
                role="group"
                aria-label="Suggested answers"
              >
                {question.choices.map(({ value, label }) => {
                  const selected = question.selected.includes(value)
                  return (
                    <button
                      type="button"
                      key={value}
                      disabled={disabled}
                      aria-pressed={selected}
                      onClick={() => question.choose(value)}
                    >
                      {question.multiple && <span aria-hidden="true">{selected ? '✓' : ''}</span>}
                      {label}
                    </button>
                  )
                })}
              </div>
            )}
          </div>
        )}
        {children}
      </ObjectHistory>
    </div>
  )
}
