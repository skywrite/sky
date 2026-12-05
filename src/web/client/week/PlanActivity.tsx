import { Loader, Skeleton } from '@mantine/core'
import { useEffect, useState } from 'react'
import type { PlanAction, PlanWork } from './usePlanFlow.ts'

const reading = 'Reading last week and what is waiting…'
const thinking: Record<PlanAction, string[]> = {
  propose: [
    'Weighing what matters this week…',
    'Looking at what was promised…',
    'Checking what is due…',
    'Looking for what is holding people up…',
    'Comparing the week with your goals…',
    'Checking what carried over…',
  ],
  rethink: [
    'Rereading the week with your direction…',
    'Weighing what still belongs…',
    'Checking what is due…',
    'Looking for what your direction changes…',
  ],
  compose: ['Reading your choices…', 'Finding what the week is about…'],
  revise: ['Working through your change…', 'Keeping the rest as it is…'],
  save: ['Saving the plan…'],
}
const writing: Record<PlanAction, string[]> = {
  propose: ['Writing your choices…', 'Giving each one a reason…', 'Putting the strongest first…'],
  rethink: ['Writing your choices…', 'Giving each one a reason…', 'Putting the strongest first…'],
  compose: ['Writing the summary…', 'Putting the plan together…'],
  revise: ['Rewriting the plan…'],
  save: ['Saving the plan…'],
}
const stages: Record<PlanAction, string[]> = {
  propose: ['Read your notebook', 'Weigh the week', 'Write the choices'],
  rethink: ['Read your notebook', 'Weigh the week', 'Write the choices'],
  compose: ['Read your choices', 'Write the summary', 'Put the plan together'],
  revise: ['Read the plan', 'Work through the change', 'Rewrite the plan'],
  save: ['Save the plan'],
}
const descriptions: Record<PlanAction, string> = {
  propose: 'Priorities to confirm and goals to pick from, with a reason for each.',
  rethink: 'Goals to pick from again, weighed with your direction.',
  compose: 'Your priorities and goals as one plan, with a short summary on top.',
  revise: 'The same plan, with the change you asked for.',
  save: 'The plan, saved as the week’s file.',
}

function RowSkeletons() {
  return (
    <div className="sky-wplan-skeletons" aria-hidden="true">
      {[78, 64, 71, 52].map((width) => (
        <div className="sky-wplan-skeleton" key={width}>
          <Skeleton height={24} width={24} radius={8} />
          <div>
            <Skeleton height={16} width={`${width}%`} radius="sm" />
            <Skeleton height={11} width={`${width - 18}%`} radius="sm" mt={10} />
          </div>
        </div>
      ))}
    </div>
  )
}

/** Sky at work on the plan: what it is doing, for how long, and how far along. Stages move only as the work does. */
export function PlanActivity({ work }: { work: PlanWork }) {
  const stage = work.progress?.stage
  const [{ seconds, caption }, setTiming] = useState({ seconds: 0, caption: 0 })
  useEffect(() => {
    const stageStarted = performance.now()
    const tick = () => {
      const now = performance.now()
      setTiming({
        seconds: Math.floor((now - work.started) / 1000),
        caption: Math.floor((now - stageStarted) / 7000),
      })
    }
    tick()
    const timer = setInterval(tick, 1000)
    return () => clearInterval(timer)
  }, [work.started, work.action, stage])
  const steps = stages[work.action]
  const active = Math.min(steps.length - 1, stage === 'writing' ? 2 : stage === 'thinking' ? 1 : 0)
  const captions = stage === 'writing' ? writing[work.action] : thinking[work.action]
  const proposing = work.action === 'propose' || work.action === 'rethink'
  const heading = proposing && (!stage || stage === 'context') ? reading : captions[caption % captions.length]
  return (
    <>
      <section className="sky-mi-activity" aria-label="Sky activity">
        <div className="sky-mi-activity-heading">
          <Loader size={28} aria-hidden="true" />
          <div className="sky-mi-activity-copy" role="status" aria-live="polite">
            <strong key={heading}>{heading}</strong>
            <span>
              {seconds >= 45 ? 'Still working. You can leave this open while Sky finishes.' : descriptions[work.action]}
            </span>
          </div>
          <span className="sky-mi-elapsed" aria-hidden="true">
            {seconds}s
          </span>
        </div>
        <ol className="sky-mi-stages" aria-label="Progress">
          {steps.map((label, index) => (
            <li
              key={label}
              data-state={index < active ? 'done' : index === active ? 'active' : 'waiting'}
              aria-current={index === active ? 'step' : undefined}
            >
              <span className="sky-mi-stage-mark" aria-hidden="true">
                {index < active ? '✓' : index + 1}
              </span>
              <span>{label}</span>
            </li>
          ))}
        </ol>
        {work.progress?.documents !== undefined && (
          <p className="sky-mi-context-count">
            {work.progress.documents
              ? `${work.progress.documents} notes and plans in context`
              : 'Starting from what you add here'}
          </p>
        )}
      </section>
      {proposing && <RowSkeletons />}
    </>
  )
}
