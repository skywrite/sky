import { inPlace } from '../shell/inPlace.ts'
import { WAITING_ON_HREF } from './routes.ts'
import type { WaitingOn } from './useWaitingOn.ts'

/** Waiting On's row under Needs You, with how many things are off track and not followed up on yet. */
export function SidebarWaitingOn({
  waitingOn: { report },
  active,
  navigate,
}: {
  waitingOn: WaitingOn
  active: boolean
  navigate: (to: string) => void
}) {
  const count = report?.rows.filter(({ group, nudged }) => group === 'off' && !nudged).length ?? 0
  return (
    <a
      href={WAITING_ON_HREF}
      className="sky-thread"
      data-active={active}
      aria-current={active ? 'page' : undefined}
      onClick={(event) => inPlace(event, () => navigate(WAITING_ON_HREF))}
    >
      <span>Waiting On</span>
      {count > 0 && (
        <span className="sky-meta" aria-label={`${count} off track`}>
          {count}
        </span>
      )}
    </a>
  )
}
