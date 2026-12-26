import { applicationLabel } from '#lib/involvement/application.ts'
import type { Discussion, Findings } from '#lib/involvement/discussion.ts'
import { agentSettingsHref, SETTINGS_SECTION_TITLES } from '../agents/routes.ts'
import { QuietLink } from './QuietLink.tsx'
import './ReviewDiscussion.css'

const recommendation: Record<Findings['recommendation'], string> = {
  ready: applicationLabel.approval,
  changes: 'Codex recommends changes',
  decline: 'Codex recommends passing on this change',
  blocked: 'Codex couldn’t finish the review',
}

export function ReviewDiscussion({
  name,
  agent,
  navigate,
  thread,
  connected,
}: {
  name: string
  agent: string
  navigate: (path: string) => void
  thread: Discussion
  connected: boolean
}) {
  const { rounds, final, application, problem, help } = thread
  const last = rounds.at(-1)
  const waiting = last && !last.answer
  const heading = application
    ? applicationLabel[application.status]
    : final
      ? recommendation[final.recommendation]
      : !connected
        ? 'Discussion paused'
        : problem || last?.answer?.blocked
          ? 'Review blocked'
          : waiting
            ? 'Waiting for ' + name
            : 'In review with Codex'
  return (
    <section className="sky-review-discussion" aria-label="Codex review">
      <h3 role="status">{heading}</h3>
      {application && (
        <p className="sky-review-result">
          {application.detail ??
            (application.status === 'verified'
              ? 'The changes are unstaged and uncommitted. Sky’s project checks passed.'
              : application.status === 'failed'
                ? 'Your changes are uncommitted. Inspect bun run dev:check in src before incorporating this fix.'
                : application.status === 'applied'
                  ? 'Your changes are uncommitted. Sky has not yet confirmed the checks.'
                  : 'No changes were applied. You can ask Codex to reconsider in the same tab.')}
        </p>
      )}
      {final ? (
        <>
          <p>{final.summary}</p>
          <dl className="sky-review-brief">
            <dt>Fixes</dt>
            <dd>{final.fixes}</dd>
            <dt>Checks</dt>
            <dd>{final.checks}</dd>
            <dt>Risks</dt>
            <dd>{final.risks}</dd>
          </dl>
        </>
      ) : (
        <p>
          {connected && !problem && last && <strong>{last.answer ? name : 'Codex'}</strong>}
          {!connected
            ? 'Reopen in Codex to continue with the same proposal and conversation.'
            : (problem ??
              last?.answer?.text ??
              last?.message ??
              `Codex can ask ${name} questions and request changes directly. You can join them in Herdr.`)}
        </p>
      )}
      {connected && problem && help && (
        <QuietLink small href={agentSettingsHref(agent, help)} navigate={navigate}>
          {SETTINGS_SECTION_TITLES[help]}
        </QuietLink>
      )}
      {rounds.length > 0 && (
        <details>
          <summary>
            Discussion with {name} · {rounds.length} {rounds.length === 1 ? 'round' : 'rounds'}
          </summary>
          <ol>
            {rounds.map(({ id, message, kind, answer }) => (
              <li key={id}>
                <strong>Codex{kind === 'revision' ? ' · Revision requested' : ''}</strong>
                <p>{message}</p>
                {answer && (
                  <>
                    <strong>
                      {name}
                      {answer.revision ? ' · Updated diff' : ''}
                    </strong>
                    <p>{answer.text}</p>
                  </>
                )}
              </li>
            ))}
          </ol>
        </details>
      )}
    </section>
  )
}
