import { maxExchanges, suggestedAnswers } from '#lib/agents/interview.ts'
import { BuilderInterview } from '../../conversation/BuilderInterview.tsx'
import { answer, choose, revisionQuestion, type Draft, type Turn } from './brief.ts'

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
  const current = pending ? undefined : turns.pop()
  const prompt = (turn: Turn, at: number) => turn.reply.question || (at < maxExchanges ? revisionQuestion : '')
  const choices = current ? suggestedAnswers(current.reply.choices) : []
  return (
    <BuilderInterview
      kind="agent"
      request={{ text: draft.outcome.trim(), label: 'Change description', edit: () => edit('outcome') }}
      disabled={busy}
      exchanges={turns.map((turn, i) => ({
        prompt: prompt(turn, i),
        answer: answer(turn),
        edit: () => edit(i),
      }))}
      question={
        current && {
          prompt: prompt(current, turns.length),
          multiple: current.reply.multiple,
          choices:
            current.reply.multiple || !current.text.trim() || choices.includes(current.text)
              ? choices.map((value) => ({ value, label: value }))
              : [],
          selected: current.reply.multiple ? current.selected : [current.text],
          choose: (choice) =>
            current.reply.multiple ? change({ ...current, selected: choose(current, choice) }) : send(choice),
        }
      }
    />
  )
}
