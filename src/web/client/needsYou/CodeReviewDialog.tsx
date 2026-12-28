import { Checkbox, NativeSelect } from '@mantine/core'
import { useState } from 'react'
import {
  harnessNames,
  reviewSelection,
  type CodingHarness,
  type ReviewDefaults,
  type Session,
} from '#lib/coding/desktop.ts'
import { wasApplied } from '#lib/involvement/application.ts'
import type { ReviewAction } from '#lib/involvement/owner.ts'
import type { Decision, ReviewCheck } from '#lib/involvement/protocol.ts'
import { reviewChoices } from '../lib/reviewChoices.ts'
import { settingsHref } from '../settings/settingsRoutes.ts'
import { inPlace } from '../shell/inPlace.ts'
import { Actions, type Act } from './Actions.tsx'
import { ask } from './api.ts'
import { type DialogProps, tomorrow } from './dialog.ts'
import { Quiet } from './Quiet.tsx'
import { ReviewDiscussion } from './ReviewDiscussion.tsx'
import { Sheet } from './Sheet.tsx'
import { useReviewDetails } from './useReviewDetails.ts'
import './CodeReviewDialog.css'

const assessmentText: Record<ReviewCheck, string> = {
  current: 'Sky reproduced this diff against the installed revision.',
  applies: 'The patch still applies to the current commit.',
  present: 'This change appears to be in the current code already.',
  conflict: 'This patch conflicts with the current code and needs revision.',
}
const settings = settingsHref('coding-harness')

export function CodeReviewDialog(props: DialogProps<'code-review'>) {
  const { need, close, navigate, settled } = props
  const url = `/agents/_api/${encodeURIComponent(need.agent)}/requests/${need.proposal}`
  const { details, error, load } = useReviewDetails(url, need.registration)
  const [draft, setDraft] = useState<ReviewDefaults>()
  const [notice, setNotice] = useState('')

  const act = (input: ReviewAction) =>
    ask<{ session?: Session; closed?: boolean }>(url, { registration: need.registration, input })
  async function decide(decision: Decision, says: string) {
    await act({ action: 'decide', decision, seen: details?.seen })
    settled(says)
  }
  const acts: Act[] = []
  const { brief, assessment, desktop, session, discussion } = details ?? {}
  const applied = wasApplied(discussion?.application)
  const ready = discussion?.final?.recommendation === 'ready'
  const awaitingApproval = ready && !discussion.application
  const canResume = !discussion?.final || (ready && !applied)
  const selected = draft ?? (desktop && reviewSelection(desktop))
  const choices = desktop && selected && reviewChoices(desktop, selected)
  const canChoose =
    !session && canResume && assessment && desktop && desktop.harnesses.length > 0 && desktop.spaces.length > 0
  const desktopProblem =
    details?.desktopProblem ?? (session ? desktop?.spaceProblem : (choices?.spaceProblem ?? choices?.harnessProblem))
  if (details) {
    if (session && desktop) {
      const legacy = session.destination.harness === 'codex' && !session.approval && canResume && assessment
      if (legacy)
        acts.push({
          label: discussion ? 'Resume in a new Codex tab' : 'Start discussion in Codex',
          primary: true,
          effect: discussion
            ? 'This tab predates in-chat approval. Continue the same review in a new tab. The original tab stays open.'
            : `Open a new Herdr tab where Codex can work with ${need.name} and ask for your approval. The original tab stays open.`,
          run: async () => {
            await act({
              action: 'open',
              destination: session.destination,
              head: legacy.head,
              focus: true,
              upgradeSession: true,
            })
            await load()
            setNotice('Discussion opened in Herdr.')
          },
        })
      acts.push({
        label: 'Continue in Herdr',
        primary: !legacy && (!discussion?.final || awaitingApproval),
        effect:
          awaitingApproval && session.approval
            ? 'Choose Allow in Codex to apply this diff and run checks. Changes stay uncommitted.'
            : notice || 'Return to the existing ' + harnessNames[session.destination.harness] + ' review.',
        run: async () => {
          const result = await act({ action: 'continue' })
          if (result.closed) {
            await load()
            setNotice('The original terminal is unavailable. Choose a Space to start a fresh review.')
          } else setNotice('Selected the review in Herdr.')
        },
      })
    } else if (canChoose && selected && choices?.available) {
      const { harness, space, background } = selected
      acts.push({
        label: 'Review in ' + harnessNames[harness],
        primary: true,
        effect:
          harness === 'codex'
            ? `Codex works with ${need.name} in Herdr and asks you there before applying the reviewed fix.`
            : `Shares the proposal and diff with ${harnessNames[harness]} for review in a new Herdr tab.`,
        run: async () => {
          if (!space) return
          const result = await act({
            action: 'open',
            head: assessment.head,
            focus: !background,
            destination: { terminal: 'herdr', space, harness },
          })
          await load()
          if (result.closed) return
          setNotice(background ? 'Review tab opened in the background.' : 'Review tab opened in Herdr.')
        },
      })
    }
    acts.push({
      label: 'Ask for changes',
      step: {
        label: 'What should change?',
        placeholder: 'Add a test that reproduces the failure',
        send: 'Send to ' + need.name,
        effect: 'Sky delivers your feedback when the agent connects. A revised proposal will come back for review.',
      },
      run: (feedback) => decide({ action: 'changes', feedback }, 'Requested changes from ' + need.name + '.'),
    })
    if (!applied)
      acts.push({
        label: 'Keep local',
        run: () => decide({ action: 'local' }, 'The fix stays with ' + need.name + '.'),
      })
    acts.push({
      label: 'Mark incorporated',
      primary: discussion?.application?.status === 'verified',
      effect: 'Tells ' + need.name + ' you incorporated the change. Leaves your working copy as is.',
      run: () => decide({ action: 'incorporated' }, 'You marked the change as incorporated.'),
    })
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
          {assessment && details.patch && (
            <p className="sky-ny-effect" data-blocked={assessment.check === 'conflict' || undefined}>
              {assessmentText[assessment.check]} Checked against <code>{assessment.head.slice(0, 8)}</code>.
            </p>
          )}
          {discussion && (
            <ReviewDiscussion
              name={need.name}
              agent={need.agent}
              navigate={navigate}
              thread={discussion}
              connected={session?.destination.harness === 'codex'}
            />
          )}
          <details className="sky-review-evidence" open={!discussion}>
            <summary>
              {need.name}’s{' '}
              {discussion?.rounds.some((round) => round.answer?.revision) ? 'revised proposal' : 'proposal'}
            </summary>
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
          </details>
          {assessment && details.patch && (
            <section className="sky-review-patch">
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
          {!applied && (
            <p className="sky-review-hint">Feedback here goes to {need.name} and leaves your files unchanged.</p>
          )}
        </>
      )}
      <Actions
        navigate={navigate}
        ready={applied || !!session || !!selected?.space}
        acts={[...acts, tomorrow(props)]}
      />
    </Sheet>
  )
}
