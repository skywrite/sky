import { Button } from '@mantine/core'
import type { WizardView } from '#lib/decisionWizard/session.ts'
import { Elapsed } from './Elapsed.tsx'

const STEPS = ['reading', 'thinking', 'writing'] as const

/**
 * Initial preparation continues in the background when the person leaves the page.
 */
export function Thinking({ run, onRetry, onDiscard }: { run: WizardView; onRetry: () => void; onDiscard: () => void }) {
  if (run.status === 'failed')
    return (
      <>
        <h2>Sky could not finish thinking</h2>
        <p className="sky-wizard-lede">{run.error ?? 'Something went wrong while Sky was thinking this through.'}</p>
        <p className="sky-wizard-note">Nothing was saved to your notebook. Starting again takes several minutes.</p>
        <div className="sky-wizard-actions">
          <Button onClick={onDiscard}>Discard</Button>
          <Button variant="primary" onClick={onRetry}>
            Start the thinking again
          </Button>
        </div>
      </>
    )
  const at = STEPS.indexOf(run.stage ?? 'reading')
  const read = run.read
  const labels = [
    read
      ? `Read what bears on this: ${read.goals} goal${read.goals === 1 ? '' : 's'}, ${read.inForce} decision${read.inForce === 1 ? '' : 's'} in force, ${read.notes} note${read.notes === 1 ? '' : 's'}`
      : 'Reading what bears on this in your notebook',
    run.decided ? 'Thinking it through at full effort' : 'Clarifying the question and identifying alternatives',
    'Writing up what you will be asked',
  ]
  return (
    <>
      <h2>Sky is thinking this through</h2>
      <p className="sky-wizard-lede">
        {run.decided
          ? 'Sky is reconstructing what you knew when you decided.'
          : 'Sky is using Reasoning to read your notebook and clarify the decision. You’ll get to check the question and options before investigating the tradeoffs.'}
      </p>
      <div className="sky-wizard-wait">
        <Elapsed key={run.since} elapsedMs={run.elapsedMs} />
        <ol className="sky-wizard-think" role="status">
          {labels.map((label, n) => (
            <li key={label} data-state={n < at ? 'done' : n === at ? 'now' : undefined}>
              <i aria-hidden="true" />
              {label}
            </li>
          ))}
        </ol>
      </div>
      <div className="sky-wizard-read">
        <h3>You can leave this page</h3>
        <p>
          Sky keeps going. The decision waits for you on the Decisions list, and this tab’s title changes when it is
          ready.
        </p>
      </div>
    </>
  )
}
