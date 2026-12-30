import { Textarea } from '@mantine/core'
import { useCallback, useEffect, useState } from 'react'
import type { AssignmentCommand, AssignmentDetails, AssignmentReport } from '#lib/agents/assignments.ts'
import { asksForProductChoices, asksForWebAccess, productReview } from '#lib/agents/productReview.ts'
import type { ViewDraftAnswer } from '#lib/views/schema.ts'
import { DraftText } from '../agents/Assignments.tsx'
import { PublishedApps } from '../agents/PublishedApps.tsx'
import { request } from '../agents/request.ts'
import { ViewFrame } from '../views/ViewFrame.tsx'
import { type Act, Actions } from './Actions.tsx'
import { type DialogProps, tomorrow } from './dialog.ts'
import { reviewTarget } from './reviewTarget.ts'
import { Sheet } from './Sheet.tsx'

/** An agent's work, stopped on the owner: a draft to approve, a question to answer, an interactive view, or a try that failed. */
export function AssignmentDialog(props: DialogProps<'assignment'>) {
  const { need, close, navigate, settled } = props
  const { agent, name, work, href } = need
  const [details, setDetails] = useState<AssignmentDetails | null>(null)
  const [problem, setProblem] = useState('')
  const [answer, setAnswer] = useState('')
  const [viewAnswer, setViewAnswer] = useState<ViewDraftAnswer | null>(null)
  const [viewFailed, setViewFailed] = useState(false)

  const load = useCallback(async () => {
    setProblem('')
    setViewFailed(false)
    setViewAnswer(null)
    try {
      const report = await request<AssignmentReport>(`/${agent}/assignments?id=${encodeURIComponent(work)}`)
      if (!report.selected) throw new Error(`${name} no longer lists this work.`)
      setDetails(report.selected)
    } catch (error) {
      setProblem(error instanceof Error ? error.message : String(error))
    }
  }, [agent, name, work])

  useEffect(() => {
    void load()
  }, [load])

  const viewTarget = need.requestApp ? undefined : reviewTarget(details, need.status)
  const hasActiveView = Boolean(viewTarget && !viewFailed)
  const viewEndpoint = viewTarget
    ? `/agents/_api/${encodeURIComponent(agent)}/assignments/view?id=${encodeURIComponent(details!.id)}&revision=${encodeURIComponent(viewTarget.revision)}`
    : null

  const products =
    !need.requestApp &&
    !viewTarget &&
    details &&
    ['waiting', 'review'].includes(details.status) &&
    productReview(details.draft)
  if (
    products &&
    (details.status === 'review' || asksForProductChoices(details.summary) || asksForWebAccess(details.summary))
  )
    return (
      <Sheet need={need} close={close} navigate={navigate}>
        <PublishedApps agent={agent} target={details.requestApp} apps={details.apps} navigate={navigate} />
        <p className="sky-ny-notes">
          Review {products.length === 1 ? 'the product photo' : 'the ' + products.length + ' product photos'} one at a
          time.{' '}
          {details.status === 'waiting' && asksForWebAccess(details.summary)
            ? 'A reply cannot change website access. You can leave the lookup open and continue other items in Work.'
            : 'Choose what ' + name + ' should research or pass on.'}
        </p>
        <Actions navigate={navigate} acts={[{ label: 'Review in Work', href, primary: true }, tomorrow(props)]} />
      </Sheet>
    )

  const awaitingGoAhead = details?.status === 'waiting' && Boolean(details.awaitingGoAhead)

  // The version shown is the version approved. If the work moved on meanwhile, the agent refuses.
  const submit = async (
    command: Pick<AssignmentCommand, 'action'> & { feedback?: string; revision?: string; viewAnswer?: true },
    says: string,
  ) => {
    const id = details!.id
    const revision = command.revision ?? details!.revision
    await request(`/${agent}/assignments`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...command, id, revision }),
    })
    settled(says, href)
  }

  const submitInvitationFeedback = async (text: string, says: string) => {
    const revision = viewTarget?.revision ?? details?.steeringRevision
    if (!details || !revision) throw new Error(`${name} updated this work. Reload before replying.`)
    await request(`/${agent}/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        requestId: crypto.randomUUID(),
        text,
        replyTo: { id: details.id, revision },
        asFeedback: true,
        viewAnswer: hasActiveView && viewAnswer ? details.acceptsViewAnswer : undefined,
      }),
    })
    settled(says, href)
  }

  const resolvedAnswerText = hasActiveView && viewAnswer ? viewAnswer.text : answer.trim()
  const isInvitation =
    need.status === 'invitation' ||
    (Boolean(viewTarget?.preview) && !['waiting', 'review', 'failed'].includes(details?.status ?? ''))

  const ways: Record<string, Act[]> = {
    review:
      hasActiveView && viewAnswer
        ? [
            {
              label: viewAnswer.label ?? 'Send choices',
              effect: `${name} receives your selections for “${details?.title}”. Nothing is purchased or sent.`,
              primary: true,
              run: () =>
                submit(
                  { action: 'revise', feedback: viewAnswer.text, viewAnswer: details?.acceptsViewAnswer },
                  `${name} has your selections for “${details?.title}”.`,
                ),
            },
            {
              label: 'Approve',
              effect: 'This approves the draft you see. Nothing is sent or published.',
              run: () => submit({ action: 'approve' }, `You approved “${details?.title}”.`),
            },
          ]
        : [
            {
              label: 'Approve',
              effect: 'This approves the draft you see. Nothing is sent or published.',
              primary: true,
              run: () => submit({ action: 'approve' }, `You approved “${details?.title}”.`),
            },
            {
              label: 'Ask for changes',
              step: {
                label: 'What should change?',
                placeholder: 'Shorten the second paragraph',
                send: `Send back to ${name}`,
                effect: 'It comes back here when the next version is ready.',
              },
              run: (feedback) =>
                submit({ action: 'revise', feedback }, `${name} has your changes for “${details?.title}”.`),
            },
          ],
    waiting: awaitingGoAhead
      ? [
          {
            label: 'Approve approach',
            effect: 'Starts work using this approach. Separate action approvals still apply.',
            primary: true,
            run: () =>
              submit({ action: 'approveApproach' }, `You approved ${name}’s approach for “${details?.title}”.`),
          },
          {
            label: 'Request changes',
            step: {
              label: 'What should change in the approach?',
              placeholder: 'Focus on the top three options first',
              send: `Send back to ${name}`,
              effect: 'Updates the proposed approach and keeps it on hold until you approve.',
            },
            run: (feedback) =>
              submit(
                { action: 'revise', feedback },
                `${name} updated the proposed approach for “${details?.title}”. It stays on hold until you approve.`,
              ),
          },
        ]
      : [
          {
            label: hasActiveView && viewAnswer?.label ? viewAnswer.label : 'Send answer',
            effect: `${name} goes on as soon as it has your answer.`,
            primary: true,
            run: () =>
              submit(
                {
                  action: 'revise',
                  feedback: resolvedAnswerText,
                  viewAnswer: hasActiveView && viewAnswer ? details?.acceptsViewAnswer : undefined,
                },
                `${name} received your response.`,
              ),
          },
        ],
    invitation: [
      {
        label: hasActiveView && viewAnswer?.label ? viewAnswer.label : 'Send answer',
        effect: `${name} receives your choices for the next run.`,
        primary: true,
        run: () =>
          submitInvitationFeedback(resolvedAnswerText, `${name} received your choices for “${details?.title}”.`),
      },
      {
        label: 'Dismiss',
        effect: 'Closes this feedback prompt without changing the assignment.',
        run: () =>
          submit(
            { action: 'dismiss', revision: viewTarget?.revision ?? details?.steeringRevision },
            `Dismissed ${name}’s update for “${details?.title}”.`,
          ),
      },
    ],
    failed: [
      {
        label: 'Try again',
        effect: `${name} starts this draft over.`,
        primary: true,
        run: () => submit({ action: 'retry' }, `${name} is trying again.`),
      },
    ],
  }

  const modeKey = isInvitation ? 'invitation' : details?.status
  const needsManualAnswer = (modeKey === 'waiting' && !awaitingGoAhead) || modeKey === 'invitation'
  const showTextarea = needsManualAnswer && (!hasActiveView || !viewAnswer)
  const ready = !needsManualAnswer
    ? hasActiveView && viewAnswer
      ? viewAnswer.ready !== false
      : true
    : hasActiveView && viewAnswer
      ? viewAnswer.ready !== false && viewAnswer.text.trim() !== ''
      : answer.trim() !== ''

  return (
    <Sheet need={need} wide={Boolean(need.hasView || hasActiveView)} close={close} navigate={navigate}>
      <PublishedApps
        agent={agent}
        target={need.requestApp}
        apps={details ? details.apps : need.apps}
        navigate={navigate}
      />
      {!details && !problem && <p role="status">Opening {name}’s work…</p>}
      {problem && (
        <p className="sky-ny-effect" data-blocked role="alert">
          {problem}
        </p>
      )}
      {details &&
        (() => {
          const headingText = need.line.text.trim()
          const bodyText = isInvitation
            ? details.preview?.question || details.preview?.summary || details.summary
            : details.summary
          // Avoid echoing the exact question already shown in the dialog title when an interactive view is open.
          if (hasActiveView && bodyText && headingText.includes(bodyText.trim())) return null
          return isInvitation ? (
            <p className="sky-ny-notes">{bodyText}</p>
          ) : details.status === 'waiting' ? (
            <blockquote className="sky-ny-quote">
              <p>{bodyText}</p>
            </blockquote>
          ) : (
            <p className="sky-ny-notes">{bodyText}</p>
          )
        })()}

      {hasActiveView && viewEndpoint && (
        <ViewFrame
          key={viewEndpoint}
          endpoint={viewEndpoint}
          title={viewTarget?.view.title ?? details?.title}
          onAnswerChange={setViewAnswer}
          onUnavailable={() => setViewFailed(true)}
        />
      )}

      {details?.draft && !products && !hasActiveView && (
        <article className="sky-ny-paper">
          {/* As it was written, like on the agent's own page: what an agent wrote must never load or link anything. */}
          <DraftText text={details.draft} />
        </article>
      )}

      {details?.draft && hasActiveView && (
        <details className="sky-ny-view-details">
          <summary>Full text report</summary>
          <article className="sky-ny-paper">
            <DraftText text={details.draft} />
          </article>
        </details>
      )}

      {showTextarea &&
        (hasActiveView ? (
          <details className="sky-ny-view-details" open={answer.trim().length > 0 || undefined}>
            <summary>Or write a custom reply instead</summary>
            <Textarea
              className="sky-ny-draft"
              label="Your answer"
              autosize
              minRows={2}
              maxLength={4000}
              value={answer}
              onChange={(event) => setAnswer(event.currentTarget.value)}
            />
          </details>
        ) : (
          <Textarea
            className="sky-ny-draft"
            label="Your answer"
            autosize
            minRows={2}
            autoFocus
            maxLength={4000}
            value={answer}
            onChange={(event) => setAnswer(event.currentTarget.value)}
          />
        ))}
      <Actions
        navigate={navigate}
        ready={ready}
        acts={[
          ...(details && modeKey ? (ways[modeKey] ?? []) : problem ? [{ label: 'Try again', run: load }] : []),
          { label: 'Open in Work', href },
          tomorrow(props),
        ]}
      />
    </Sheet>
  )
}
