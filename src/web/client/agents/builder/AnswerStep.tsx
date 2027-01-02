import { suggestedAnswers } from '#lib/agents/interview.ts'
import { BuilderInterview } from '../../conversation/BuilderInterview.tsx'
import { answer, choose, type Draft, type Turn } from './brief.ts'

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
  const turns = draft.turns.slice(0, count)
  const last = turns.at(-1)
  const current = pending && last && answer(last) ? undefined : turns.pop()
  const choices = current ? suggestedAnswers(current.reply.choices) : []
  return (
    <BuilderInterview
      kind="agent"
      request={{ text: draft.outcome.trim(), label: 'Change description', edit: () => edit('outcome') }}
      disabled={busy}
      exchanges={turns.map((turn, i) => ({
        prompt: turn.reply.question ? (
          <>
            <p>{turn.reply.reflection}</p>
            {turn.reply.question}
          </>
        ) : (
          turn.reply.reflection
        ),
        answer: answer(turn),
        edit: () => edit(i),
      }))}
      question={
        current && current.reply.question
          ? {
              context: <p>{current.reply.reflection}</p>,
              prompt: current.reply.question,
              multiple: current.reply.multiple,
              choices:
                current.reply.multiple || !current.text.trim() || choices.includes(current.text)
                  ? choices.map((value) => ({ value, label: value }))
                  : [],
              selected: current.reply.multiple ? current.selected : [current.text],
              choose: (choice) =>
                current.reply.multiple ? change({ ...current, selected: choose(current, choice) }) : send(choice),
            }
          : undefined
      }
    >
      {current && !current.reply.question && (
        <div className="sky-turn">
          <div className="sky-who">sky</div>
          <div className="sky-body">{current.reply.reflection}</div>
        </div>
      )}
    </BuilderInterview>
  )
}
