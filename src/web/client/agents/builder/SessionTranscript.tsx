import { Button } from '@mantine/core'
import { useEffect, useState } from 'react'
import type { BuilderSession } from '#lib/agents/builderSession.ts'
import type { Proposal } from '#lib/agents/interview.ts'
import { inPlace } from '../../shell/inPlace.ts'
import { AGENTS_HREF } from '../routes.ts'
import { answer, revisionQuestion, sections } from './brief.ts'
import { sessionUrl } from './draft.ts'
import './SessionTranscript.css'

type Message =
  | { label: string; text: string }
  | { label: string; text: string; choices: string[]; details: string; brief: Proposal; index: number }

function briefText(fields: Partial<Proposal>) {
  const labels = { name: 'Name', role: 'Role', ...sections }
  return (Object.keys(labels) as (keyof Proposal)[])
    .filter((key) => fields[key])
    .map((key) => labels[key] + '\n' + fields[key])
    .join('\n\n')
}

export function SessionTranscript({
  session,
  navigate,
}: {
  session: BuilderSession
  navigate: (path: string) => void
}) {
  const { id, revision, data, created, failure } = session
  const [notice, show] = useState('')
  const title = created?.name ?? data.edits.role ?? data.turns.at(-1)?.reply.brief.role ?? 'New agent'
  useEffect(() => {
    document.title = 'sky · ' + title + ' · Setup transcript'
  }, [title])
  const turns = data.turns.flatMap((turn, i) => {
    const { reply, trace } = turn
    const question =
      reply.question ||
      (reply.destination !== 'agent' ? reply.reflection : answer(turn) ? revisionQuestion : 'Brief ready')
    const details = trace
      ? [
          trace.model,
          trace.effort && trace.effort + ' effort',
          trace.time,
          'prompt ' + trace.prompt,
          trace.attempts > 1 ? 'retried' : '',
        ]
          .filter(Boolean)
          .join(' · ')
      : ''
    return [
      { label: 'Sky', text: question, choices: reply.choices, details, brief: reply.brief, index: i },
      ...(answer(turn)
        ? [{ label: i === data.turns.length - 1 && !failure ? 'Draft answer' : 'You', text: answer(turn) }]
        : []),
    ]
  })
  const messages: Message[] = [{ label: 'You', text: data.outcome }, ...turns]
  const final = created ?? {
    ...data.turns.at(-1)?.reply.brief,
    ...(data.identity && { name: data.identity.name }),
    ...data.edits,
  }
  const brief = briefText(final)
  const copy = async (link: boolean) => {
    const transcript = messages
      .map((m) =>
        [m.label, m.text, 'choices' in m ? m.choices.join(' · ') : '', 'details' in m ? m.details : '']
          .filter(Boolean)
          .join('\n'),
      )
      .join('\n\n')
    try {
      await navigator.clipboard.writeText(
        link
          ? new URL(sessionUrl(id, session.step, revision), location.origin).href
          : [id + ' · ' + revision, transcript, failure?.message, brief].filter(Boolean).join('\n\n'),
      )
      show(link ? 'Session link copied' : 'Transcript copied')
    } catch {
      show('Couldn’t copy. Select the text or copy the address from your browser.')
    }
  }
  return (
    <div className="builder-transcript">
      <header className="builder-pair">
        <a className="builder-link" href={AGENTS_HREF} onClick={(event) => inPlace(event, () => navigate(AGENTS_HREF))}>
          ‹ Agents
        </a>
        {!created && <Button onClick={() => navigate(sessionUrl(id))}>Open latest setup</Button>}
      </header>
      <h1>{title}</h1>
      <p>
        {created ? 'Agent created' : 'Setup transcript'} · {session.updated.slice(0, 16).replace('T', ' ')} UTC
      </p>
      <div className="builder-links">
        <button className="builder-link" onClick={() => void copy(true)}>
          Copy session link
        </button>
        <button className="builder-link" onClick={() => void copy(false)}>
          Copy transcript
        </button>
        <span role="status">{notice}</span>
      </div>
      {messages.map((m, i) => (
        <article key={i}>
          <h3>{m.label}</h3>
          <div>{m.text}</div>
          {'choices' in m && !!m.choices.length && (
            <ul>
              {m.choices.map((choice) => (
                <li key={choice}>{choice}</li>
              ))}
            </ul>
          )}
          {'details' in m && (
            <details>
              <summary>Details for turn {m.index + 1}</summary>
              <small>{m.details}</small>
              <div>{briefText(m.brief)}</div>
            </details>
          )}
        </article>
      ))}
      {failure && <p role="alert">{failure.message}</p>}
      {brief && (
        <details>
          <summary>{created ? 'Final brief' : 'Draft brief'}</summary>
          <div>{brief}</div>
        </details>
      )}
    </div>
  )
}
