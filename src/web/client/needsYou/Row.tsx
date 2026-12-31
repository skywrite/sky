import { requestLabels } from '#universal/agentRequests.ts'
import type { Need, NeedKind } from '../../../service/handler/needsYou/types.ts'
import { AssignmentLimit } from '../agents/AssignmentLimit.tsx'
import { agentAppHref } from '../agents/routes.ts'
import { interactiveReview } from './agentRequests.ts'
import { Chevron } from './Chevron.tsx'
import type { Settled } from './dialog.ts'
import { Due } from './Due.tsx'
import { Names } from './Names.tsx'
import { Quiet } from './Quiet.tsx'
import { QuietLink } from './QuietLink.tsx'
import { RequestTime } from './RequestTime.tsx'
import { ReviewPreview } from './ReviewPreview.tsx'
import { SettledRow } from './SettledRow.tsx'
import { ViaMark } from './ViaMark.tsx'

const progress = {
  blocked: 'Blocked',
  continuing: 'Continuing',
  finished: 'Finished',
} as const

/** The row's button. A decision's buttons are its answers, so it has no word of its own here. */
const VERB: Record<NeedKind, string | null> = {
  response: 'Reply',
  decision: null,
  review: 'Review',
  direction: 'Answer',
  followthrough: 'Open',
}

/** Longer answers wait in the dialog, next to what they mean. */
const FITS = 16

/** The two answers a decision's row can carry, each short enough for a button. */
function answersOf(need: Need): { short: string; says: string }[] {
  if (need.kind !== 'decision') return []
  const answers =
    need.type === 'decision'
      ? need.options.map(({ short, title }) => ({ short, says: title }))
      : 'answers' in need
        ? (need.answers ?? [])
        : []
  return answers.length === 2 && answers.every(({ short }) => short && short.length <= FITS) ? answers : []
}

/** One thing that needs the owner: who wants what, when it is needed by, and one quiet button. */
export function Row({
  need,
  inAgent,
  reload,
  settled,
  first,
  open,
  navigate,
}: {
  need: Need
  inAgent?: boolean
  reload?: () => void
  settled?: Settled
  /** The one to start with */
  first?: boolean
  /** Open it, for a decision with one of its answers already picked. Nothing is decided there yet. */
  open: (need: Need, picked?: number) => void
  navigate: (path: string) => void
}) {
  if (settled) return <SettledRow settled={settled} navigate={navigate} />
  const hasInteractiveView = interactiveReview(need)
  const review = inAgent && hasInteractiveView ? need : null
  const category =
    (!inAgent || need.requestCategory === 'decision') && need.requestCategory && requestLabels[need.requestCategory]
  const state = need.type === 'code-review' && need.requestState === 'finished' ? undefined : need.requestState
  const target =
    need.type === 'assignment' && need.requestApp
      ? agentAppHref(need.agent, need.requestApp.slug, need.requestApp.focus)
      : null
  const page = need.type === 'page' ? need.href : target
  const answers = answersOf(need)
  const source = need.line.names[0]
  const verb =
    need.type === 'browser'
      ? 'Verify'
      : need.type === 'code-review' &&
          need.reviewing &&
          (!need.stage || ['waiting', 'discussing', 'paused', 'blocked'].includes(need.stage))
        ? 'Continue'
        : need.type === 'page'
          ? (need.action ?? 'Open')
          : need.type === 'assignment' && need.status === 'failed'
            ? 'Open'
            : hasInteractiveView
              ? 'Review'
              : VERB[need.kind]
  const go = () => (page ? navigate(page) : open(need))
  return (
    <article
      className="sky-ny-item"
      data-interactive-review={review ? true : undefined}
      data-code-review={need.type === 'code-review' || undefined}
    >
      <div
        className="sky-ny-row"
        data-end={answers.length || target ? 'answers' : review ? 'review' : verb ? 'button' : 'arrow'}
        onClick={go}
      >
        {!inAgent && (
          <span className="sky-ny-row-via">
            <ViaMark via={need.via} />
          </span>
        )}
        <span className="sky-ny-row-line">
          {(category || state || need.prompt || need.time || (!inAgent && hasInteractiveView)) && (
            <span className="sky-ny-context">
              {need.prompt && !inAgent && source && (
                <>
                  <Names line={{ text: source.name, names: [source] }} navigate={navigate} /> ·{' '}
                </>
              )}
              {category && <span>{category}</span>}
              {category && state && ' · '}
              {state && <span data-progress={state}>{progress[state]}</span>}
              {state && need.urgent && !need.due && <span className="sky-ny-urgent"> · Urgent</span>}
              {!inAgent && hasInteractiveView && (
                <>
                  {(category || state) && ' · '}
                  <span className="sky-ny-interactive-tag">Interactive view</span>
                </>
              )}
              {!review && (category || state || (!inAgent && hasInteractiveView)) && need.prompt && ' · '}
              {!review && need.prompt?.context}
              {need.time && (
                <>
                  {(category || state || (!inAgent && hasInteractiveView) || (!review && need.prompt)) && ' · '}
                  <RequestTime time={need.time} />
                </>
              )}
            </span>
          )}
          {review && <ReviewPreview key={review.registration + ':' + review.version} need={review} />}
          {need.prompt ? need.prompt.text : inAgent ? need.line.text : <Names line={need.line} navigate={navigate} />}
        </span>
        <Due due={need.due} first={first} />
        {target ? (
          <span className="sky-ny-answers">
            <Quiet
              onClick={(event) => {
                event.stopPropagation()
                open(need)
              }}
            >
              Details
            </Quiet>
            <QuietLink href={target} navigate={navigate}>
              Open app
            </QuietLink>
          </span>
        ) : answers.length > 0 ? (
          <span className="sky-ny-answers">
            {answers.map(({ short, says }, at) => (
              <Quiet
                key={at}
                aria-label={says}
                title={says}
                onClick={(event) => {
                  event.stopPropagation()
                  open(need, at)
                }}
              >
                {short}
              </Quiet>
            ))}
          </span>
        ) : page ? (
          <QuietLink href={page} navigate={navigate}>
            {verb}
          </QuietLink>
        ) : verb ? (
          <Quiet
            onClick={(event) => {
              event.stopPropagation()
              go()
            }}
          >
            {verb}
          </Quiet>
        ) : (
          <button
            type="button"
            className="sky-ny-arrow"
            aria-label="Open the choices"
            onClick={(event) => {
              event.stopPropagation()
              go()
            }}
          >
            <Chevron />
          </button>
        )}
      </div>
      {need.limit && 'agent' in need && need.agent && reload && (
        <AssignmentLimit key={need.limit.id} agent={need.agent} navigate={navigate} item={need.limit} />
      )}
    </article>
  )
}
