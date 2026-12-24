import { Checkbox, NativeSelect } from '@mantine/core'
import { useCallback, useEffect, useState } from 'react'
import { harnessNames, type CodingHarness, type Session } from '#lib/coding/desktop.ts'
import type { ReviewAction, ReviewDetails } from '#lib/involvement/owner.ts'
import type { Decision, ReviewCheck } from '#lib/involvement/protocol.ts'
import { Actions, type Act } from './Actions.tsx'
import { ask } from './api.ts'
import { type DialogProps, tomorrow } from './dialog.ts'
import { Quiet } from './Quiet.tsx'
import { Sheet } from './Sheet.tsx'
import './CodeReviewDialog.css'

const assessmentText: Record<ReviewCheck, string> = {
  current: 'Sky reproduced this diff against the installed revision.',
  applies: 'The patch still applies to the current commit.',
  present: 'These changes appear to be in the current commit already. Check before integrating.',
  conflict: 'This patch needs changes before it will apply to the current commit.',
}

export function CodeReviewDialog(props: DialogProps<'code-review'>) {
  const { need, close, navigate, settled } = props
  const url = `/agents/_api/${encodeURIComponent(need.agent)}/requests/${need.version}`
  const [details, setDetails] = useState<ReviewDetails>()
  const [space, setSpace] = useState('')
  const [harness, setHarness] = useState<CodingHarness>('codex')
  const [background, setBackground] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const load = useCallback(async () => {
    setError('')
    setDetails(undefined)
    try {
      const result = await ask<ReviewDetails & { registration: string }>(url)
      if (result.registration !== need.registration) throw new Error('This agent has changed. Reopen Needs You.')
      const { desktop } = result
      if (desktop) {
        const preferred = desktop.preferred
        setSpace(desktop.spaces.find((item) => item.id === preferred?.space)?.id ?? '')
        setHarness(
          preferred && desktop.harnesses.includes(preferred.harness)
            ? preferred.harness
            : (desktop.harnesses[0] ?? 'codex'),
        )
      }
      setDetails(result)
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not open this proposal.')
    }
  }, [url, need.registration])
  useEffect(() => {
    void load()
  }, [load])

  const act = (input: ReviewAction) =>
    ask<{ session?: Session; closed?: boolean }>(url, { registration: need.registration, input })
  async function decide(decision: Decision, says: string) {
    await act({ action: 'decide', decision })
    settled(says)
  }
  const acts: Act[] = []
  const { brief, assessment, desktop, session } = details ?? {}
  const choices = desktop && desktop.spaces.length > 0 && desktop.harnesses.length > 0
  const desktopProblem =
    details?.desktopProblem ??
    (desktop && !choices
      ? !desktop.spaces.length
        ? 'Create a local Space in Herdr, then refresh.'
        : 'Install a coding harness on this Mac, then refresh.'
      : undefined)
  if (details) {
    if (session && desktop)
      acts.push({
        label: 'Continue in Herdr',
        primary: true,
        effect: notice || 'Return to the existing ' + harnessNames[session.destination.harness] + ' review.',
        run: async () => {
          const result = await act({ action: 'continue' })
          if (result.closed) {
            await load()
            setNotice('The original terminal is unavailable. Choose a Space to start a fresh review.')
          } else setNotice('Selected the review in Herdr.')
        },
      })
    else if (!session && assessment && choices)
      acts.push({
        label: 'Review in ' + harnessNames[harness],
        primary: true,
        effect: `Shares the proposal and diff with ${harnessNames[harness]} for review in a new Herdr tab.`,
        run: async () => {
          const result = await act({
            action: 'open',
            head: assessment.head,
            focus: !background,
            destination: { terminal: 'herdr', space, harness },
          })
          if (result.closed) {
            await load()
            return
          }
          setDetails({ ...details, session: result.session })
          setNotice(background ? 'Review tab opened in the background.' : 'Review tab opened in Herdr.')
        },
      })
    acts.push(
      {
        label: 'Ask for changes',
        step: {
          label: 'What should change?',
          placeholder: 'Add a test that reproduces the failure',
          send: 'Send to ' + need.name,
          effect: 'Sky delivers your feedback when the agent connects. A revised proposal will come back for review.',
        },
        run: (feedback) => decide({ action: 'changes', feedback }, 'Requested changes from ' + need.name + '.'),
      },
      {
        label: 'Keep local',
        run: () => decide({ action: 'local' }, 'The fix stays with ' + need.name + '.'),
      },
      {
        label: 'Mark incorporated',
        run: () => decide({ action: 'incorporated' }, 'You marked the change as incorporated.'),
      },
    )
  }

  return (
    <Sheet
      need={need}
      close={close}
      navigate={navigate}
      line={brief ? { text: brief.title, names: [] } : need.line}
      why={
        brief && (
          <>
            {need.projectName} improvement from {need.name}
            <Quiet small onClick={() => void load()}>
              Refresh
            </Quiet>
          </>
        )
      }
    >
      {!details && !error && <p role="status">Checking the proposed change against {need.projectName}…</p>}
      {error && (
        <p role="alert" data-blocked className="sky-ny-effect">
          {error} <Quiet onClick={() => void load()}>Try again</Quiet>
        </p>
      )}
      {brief && details && (
        <>
          <dl className="sky-review-brief">
            <dt>Problem</dt>
            <dd>{brief.problem}</dd>
            <dt>Change</dt>
            <dd>{brief.change}</dd>
            <dt>Reported checks</dt>
            <dd>{brief.checks}</dd>
            <dt>Risks</dt>
            <dd>{brief.risks}</dd>
          </dl>
          {assessment && details.patch && (
            <section className="sky-review-patch">
              <p>{assessmentText[assessment.check]}</p>
              <details>
                <summary>
                  View diff · {assessment.files.length} {assessment.files.length === 1 ? 'file' : 'files'} · base{' '}
                  {brief.base.slice(0, 9)}
                </summary>
                <pre tabIndex={0} aria-label="Proposed changes">
                  {details.patch}
                </pre>
              </details>
            </section>
          )}
          {details.problem && (
            <p role="alert" className="sky-ny-effect" data-blocked>
              {details.problem}
            </p>
          )}
          {desktop && choices && !session && assessment && (
            <div className="sky-review-target">
              <NativeSelect
                label="Herdr Space"
                value={space}
                onChange={(event) => setSpace(event.currentTarget.value)}
                data={[
                  { value: '', label: 'Choose a local Space' },
                  ...desktop.spaces.map(({ id, name }) => ({ value: id, label: name })),
                ]}
              />
              <NativeSelect
                label="Coding harness"
                value={harness}
                onChange={(event) => setHarness(event.currentTarget.value as CodingHarness)}
                data={desktop.harnesses.map((value) => ({ value, label: harnessNames[value] }))}
              />
              <Checkbox
                label="Open in the background"
                checked={background}
                onChange={(event) => setBackground(event.currentTarget.checked)}
              />
            </div>
          )}
          {desktopProblem && <p className="sky-ny-suggests">{desktopProblem}</p>}
          {notice && !session && <p role="status">{notice}</p>}
          <p className="sky-review-hint">
            Decisions go back to {need.name} on the next connection. No code is applied here.
          </p>
        </>
      )}
      <Actions navigate={navigate} ready={!!session || !!space} acts={[...acts, tomorrow(props)]} />
    </Sheet>
  )
}
