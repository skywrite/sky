import { Checkbox, NativeSelect } from '@mantine/core'
import { useCallback, useEffect, useState } from 'react'
import {
  harnessNames,
  reviewSelection,
  type CodingHarness,
  type ReviewDefaults,
  type Session,
} from '#lib/coding/desktop.ts'
import type { ReviewAction, ReviewDetails } from '#lib/involvement/owner.ts'
import type { Decision, ReviewCheck } from '#lib/involvement/protocol.ts'
import { reviewChoices } from '../lib/reviewChoices.ts'
import { settingsHref } from '../settings/settingsRoutes.ts'
import { inPlace } from '../shell/inPlace.ts'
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
const settings = settingsHref('coding-harness')

export function CodeReviewDialog(props: DialogProps<'code-review'>) {
  const { need, close, navigate, settled } = props
  const url = `/agents/_api/${encodeURIComponent(need.agent)}/requests/${need.version}`
  const [details, setDetails] = useState<ReviewDetails>()
  const [draft, setDraft] = useState<ReviewDefaults>()
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const load = useCallback(async () => {
    setError('')
    setDetails(undefined)
    try {
      const result = await ask<ReviewDetails & { registration: string }>(url)
      if (result.registration !== need.registration) throw new Error('This agent has changed. Reopen Needs You.')
      setDetails(result)
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not open this proposal.')
    }
  }, [url, need.registration])
  useEffect(() => {
    setDraft(undefined)
    void load()
  }, [load])

  const act = (input: ReviewAction) =>
    ask<{ session?: Session; closed?: boolean }>(url, { registration: need.registration, input })
  async function decide(decision: Decision, says: string) {
    await act({ action: 'decide', decision, seen: details?.seen })
    settled(says)
  }
  const acts: Act[] = []
  const { brief, assessment, desktop, session } = details ?? {}
  const selected = draft ?? (desktop && reviewSelection(desktop))
  const choices = desktop && selected && reviewChoices(desktop, selected)
  const canChoose = !session && assessment && desktop && desktop.harnesses.length > 0 && desktop.spaces.length > 0
  const desktopProblem =
    details?.desktopProblem ?? (session ? desktop?.spaceProblem : (choices?.spaceProblem ?? choices?.harnessProblem))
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
    else if (canChoose && selected && choices?.available) {
      const { harness, space, background } = selected
      acts.push({
        label: 'Review in ' + harnessNames[harness],
        primary: true,
        effect: `Shares the proposal and diff with ${harnessNames[harness]} for review in a new Herdr tab.`,
        run: async () => {
          if (!space) return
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
    }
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
          {canChoose && selected && choices && (
            <div className="sky-review-target">
              <NativeSelect
                label="Herdr Space"
                value={selected.space ?? ''}
                onChange={(event) => setDraft({ ...selected, space: event.currentTarget.value || null })}
                data={[{ value: '', label: 'Choose a local Space' }, ...choices.spaces]}
              />
              <NativeSelect
                label="Coding harness"
                value={selected.harness}
                onChange={(event) => setDraft({ ...selected, harness: event.currentTarget.value as CodingHarness })}
                data={choices.harnesses}
              />
              <div className="sky-review-options">
                <Checkbox
                  label="Open in the background"
                  checked={selected.background}
                  onChange={(event) => setDraft({ ...selected, background: event.currentTarget.checked })}
                />
                <a
                  className="sky-ny-link"
                  href={settings}
                  onClick={(event) => inPlace(event, () => navigate(settings))}
                >
                  Review defaults
                </a>
              </div>
            </div>
          )}
          {desktopProblem && <p className="sky-ny-suggests">{desktopProblem}</p>}
          {notice && !session && <p role="status">{notice}</p>}
          <p className="sky-review-hint">
            Decisions go back to {need.name} on the next connection. No code is applied here.
          </p>
        </>
      )}
      <Actions navigate={navigate} ready={!!session || !!selected?.space} acts={[...acts, tomorrow(props)]} />
    </Sheet>
  )
}
