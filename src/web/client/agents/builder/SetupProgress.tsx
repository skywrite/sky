import { Drawer } from '@mantine/core'
import { suggestedAnswers, type InterviewReply } from '#lib/agents/interview.ts'
import { RailToggle } from '../../shell/railToggle.tsx'

export function SetupProgress({
  reply,
  compact,
  close,
  review,
  disabled,
}: {
  reply: InterviewReply
  compact: boolean
  close: () => void
  review: () => void
  disabled: boolean
}) {
  // A saved interview may predate topic summaries. Keep its original question.
  const { settled, current, remaining } = reply.progress ?? {
    settled: [],
    current: 'Next decision',
    remaining: [],
  }
  const guidance = suggestedAnswers(reply.choices).length
    ? reply.multiple
      ? 'Pick any combination or add your own.'
      : 'Choose one or write your own answer.'
    : 'Type or dictate your answer.'
  const topics = [
    ...settled.map((item) => ({ ...item, status: 'done' })),
    ...(reply.question
      ? [{ label: current || 'Next decision', detail: current ? guidance : reply.question, status: 'working' }]
      : []),
    ...remaining.map((label) => ({ label, detail: '', status: 'pending' })),
  ]
  const total = settled.length + ' of ' + topics.length
  const body = (
    <div className="sky-plan-scroll builder-progress">
      {!topics.length && <p>The brief is ready to review.</p>}
      {!!topics.length && (
        <>
          <div className="builder-segments" aria-hidden="true">
            {topics.map((t, i) => (
              <span key={i} data-status={t.status} />
            ))}
          </div>
          <ol className="sky-plan-steps">
            {topics.map(({ label, detail, status }, i) => (
              <li key={i} data-status={status}>
                <span
                  className="sky-plan-mark"
                  data-status={status}
                  aria-label={status === 'done' ? 'Answered' : status === 'working' ? 'Current' : 'Upcoming'}
                >
                  {status === 'done' ? '✓' : ''}
                </span>
                {detail ? (
                  <details open={status === 'working' || (status === 'done' && i === settled.length - 1)}>
                    <summary>{label}</summary>
                    <p>{detail}</p>
                  </details>
                ) : (
                  label
                )}
              </li>
            ))}
          </ol>
        </>
      )}
      {!compact && (
        <button className="builder-link" disabled={disabled} onClick={review}>
          Review now
        </button>
      )}
    </div>
  )
  if (compact)
    return (
      <Drawer
        opened
        position="bottom"
        size="70dvh"
        onClose={close}
        title={topics.length ? 'Setup Progress · ' + total : 'Setup Progress'}
        classNames={{ content: 'sky-plan-drawer', body: 'sky-plan-drawer-body', header: 'sky-plan-drawer-head' }}
      >
        {body}
      </Drawer>
    )
  return (
    <aside className="sky-plan-panel" aria-label="Setup Progress">
      <header>
        <h2>Setup Progress</h2>
        {topics.length > 0 && <span>{total}</span>}
        <RailToggle open onClick={close} />
      </header>
      {body}
    </aside>
  )
}
