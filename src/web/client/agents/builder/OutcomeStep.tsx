import { Modal } from '@mantine/core'
import { useEffect, useState, type ReactNode } from 'react'
import { sampleIdeas, type Idea } from '#lib/agents/outcomes.ts'
import { request } from '../request.ts'

function Inspiration({
  pick,
  start,
  hide,
}: {
  pick: (value: string) => void
  start: (value: string) => void
  hide: () => void
}) {
  const [notebook, source] = useState(false)
  const [ideas, setIdeas] = useState<Idea[]>()
  const [retry, reload] = useState(0)
  const [error, fail] = useState(false)
  const [evidence, inspect] = useState<Idea>()
  useEffect(() => {
    if (!notebook || ideas) return
    const controller = new AbortController()
    fail(false)
    void request<Idea[]>('/ideas', { signal: controller.signal })
      .then((data) => {
        if (!controller.signal.aborted) setIdeas(data)
      })
      .catch(() => {
        if (!controller.signal.aborted) fail(true)
      })
    return () => controller.abort()
  }, [notebook, ideas, retry])
  const options = notebook ? (ideas ?? []) : sampleIdeas
  return (
    <>
      <div className="sky-agent-tabs">
        <button aria-pressed={!notebook} onClick={() => source(false)}>
          Examples
        </button>
        <button aria-pressed={notebook} onClick={() => source(true)}>
          From my notebook
        </button>
        <button className="builder-more" aria-expanded onClick={hide}>
          Hide ideas
        </button>
      </div>
      {notebook && !ideas && !error && <p role="status">Looking for recurring themes in your notebook…</p>}
      {notebook && error && (
        <p role="alert">
          Couldn’t check your notes. <button onClick={() => reload(retry + 1)}>Retry</button>
        </p>
      )}
      {notebook && ideas?.length === 0 && (
        <p>No repeating themes yet. Describe a responsibility or choose an example.</p>
      )}
      {options.map((idea) => (
        <section key={idea.title} className="builder-idea">
          <button onClick={() => (notebook ? pick(idea.outcome) : start(idea.title + '. ' + idea.outcome))}>
            <span>
              <strong>{idea.title}</strong>
              {idea.outcome}
            </span>
            <span aria-hidden="true">→</span>
          </button>
          {idea.sources && (
            <button
              className="builder-link"
              aria-label={'Why suggest ' + idea.title + '?'}
              onClick={() => inspect(idea)}
            >
              Why this? · {idea.matches ?? idea.sources.length} entries
            </button>
          )}
        </section>
      ))}
      {evidence && (
        <Modal opened centered size="lg" title="Why Sky suggested this" onClose={() => inspect(undefined)}>
          <div className="builder-evidence">
            <h3>{evidence.title}</h3>
            <p>These notes stay private. Only the suggested wording goes into your description.</p>
            {evidence.sources?.map((s) => (
              <section key={s.href}>
                <a href={s.href} target="_blank" rel="noopener noreferrer">
                  {s.title}
                </a>
                <p>{s.excerpt}</p>
              </section>
            ))}
            <button className="builder-link" onClick={() => pick(evidence.outcome)}>
              Use this responsibility
            </button>
          </div>
        </Modal>
      )}
    </>
  )
}

export function OutcomeStep({
  value,
  change,
  start,
  children,
  busy,
}: {
  value: string
  change: (value: string) => void
  start: (value: string) => void
  children: ReactNode
  busy: boolean
}) {
  const [open, expand] = useState(false)
  return (
    <>
      <h1 className="sky-builder-prompt-title">What would you like to hand off?</h1>
      {children}
      {!busy && !value.trim() && (
        <div className="builder-inspiration">
          {!open && (
            <button className="builder-link" aria-expanded={false} onClick={() => expand(true)}>
              Need inspiration?
            </button>
          )}
          {open && (
            <Inspiration
              start={start}
              hide={() => expand(false)}
              pick={(s) => {
                change(s)
                expand(false)
              }}
            />
          )}
        </div>
      )}
    </>
  )
}
