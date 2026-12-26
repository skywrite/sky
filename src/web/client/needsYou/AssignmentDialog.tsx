import { Textarea } from '@mantine/core'
import { useCallback, useEffect, useState } from 'react'
import type { AssignmentCommand, AssignmentDetails, AssignmentReport } from '#lib/agents/assignments.ts'
import { asksForProductChoices, asksForWebAccess, productReview } from '#lib/agents/productReview.ts'
import { DraftText } from '../agents/Assignments.tsx'
import { request } from '../agents/request.ts'
import { type Act, Actions } from './Actions.tsx'
import { type DialogProps, tomorrow } from './dialog.ts'
import { Sheet } from './Sheet.tsx'

/** An agent's work, stopped on the owner: a draft to approve, a question to answer, or a try that failed. */
export function AssignmentDialog(props: DialogProps<'assignment'>) {
  const { need, close, navigate, settled } = props
  const { agent, name, work, href } = need
  const [details, setDetails] = useState<AssignmentDetails | null>(null)
  const [problem, setProblem] = useState('')
  const [answer, setAnswer] = useState('')
  const load = useCallback(async () => {
    setProblem('')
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

  const products = details && ['waiting', 'review'].includes(details.status) && productReview(details.draft)
  if (
    products &&
    (details.status === 'review' || asksForProductChoices(details.summary) || asksForWebAccess(details.summary))
  )
    return (
      <Sheet need={need} close={close} navigate={navigate}>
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
  const submit = async (command: Pick<AssignmentCommand, 'action'> & { feedback?: string }, says: string) => {
    const { id, revision } = details!
    await request(`/${agent}/assignments`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...command, id, revision }),
    })
    settled(says, href)
  }
  const ways: Record<string, Act[]> = {
    review: [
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
        run: (feedback) => submit({ action: 'revise', feedback }, `${name} has your changes for “${details?.title}”.`),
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
            label: 'Send answer',
            effect: `${name} goes on as soon as it has your answer.`,
            primary: true,
            run: () => submit({ action: 'revise', feedback: answer.trim() }, `${name} has your answer and goes on.`),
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
  return (
    <Sheet need={need} close={close} navigate={navigate}>
      {!details && !problem && <p role="status">Opening {name}’s work…</p>}
      {problem && (
        <p className="sky-ny-effect" data-blocked role="alert">
          {problem}
        </p>
      )}
      {details &&
        (details.status === 'waiting' ? (
          <blockquote className="sky-ny-quote">
            <p>{details.summary}</p>
          </blockquote>
        ) : (
          <p className="sky-ny-notes">{details.summary}</p>
        ))}
      {details?.draft && !products && (
        <article className="sky-ny-paper">
          {/* As it was written, like on the agent's own page: what an agent wrote must never load or link anything. */}
          <DraftText text={details.draft} />
        </article>
      )}
      {details?.status === 'waiting' && !awaitingGoAhead && (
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
      )}
      <Actions
        navigate={navigate}
        ready={details?.status !== 'waiting' || awaitingGoAhead || answer.trim() !== ''}
        acts={[
          ...(details ? (ways[details.status] ?? []) : problem ? [{ label: 'Try again', run: load }] : []),
          { label: 'Open in Work', href },
          tomorrow(props),
        ]}
      />
    </Sheet>
  )
}
