import { useState } from 'react'
import type { AgentSummary } from '#lib/agents/types.ts'
import type { Need } from '../../../service/handler/needsYou/types.ts'
import { waitingOnOwner } from '../needsYou/agentRequests.ts'
import { CodeReviewDialog } from '../needsYou/CodeReviewDialog.tsx'
import { Row } from '../needsYou/Row.tsx'
import type { NeedsYou } from '../needsYou/useNeedsYou.ts'
import { useOpenRow } from '../needsYou/useOpenRow.ts'
import { agentWorkHref } from './routes.ts'
import './AgentRequests.css'

/** Work has the full list. Keep the first request in sight on the agent’s other tabs. */
export function AgentRequests({
  agent,
  requests,
  needsYou,
  workList,
  search,
  navigate,
}: {
  agent: AgentSummary
  requests: Need[]
  needsYou: NeedsYou
  workList: boolean
  search: string
  navigate: (path: string, replace?: boolean) => void
}) {
  const [expanded, setExpanded] = useState(false)
  const params = new URLSearchParams(search)
  const open = params.get('request')
  params.delete('request')
  const list = location.pathname + (params.size ? '?' + params : '')
  const { shown, openRow, closeRow, isOpen } = useOpenRow({
    open,
    live: requests.filter((item) => item.type === 'code-review'),
    list,
    hrefOf: (id) => list + (params.size ? '&' : '?') + 'request=' + encodeURIComponent(id),
    keep: () => true,
    navigate,
  })
  const review = (item: Need) => {
    if (item.type === 'code-review') openRow(item.id)
    else if (item.type === 'assignment') navigate(item.href)
    else navigate(agentWorkHref(agent.key))
  }
  // Work already displays the exact broker actions. An open assignment or settings
  // page already has the controls for that request.
  const items = requests.filter((item) => {
    if (item.type === 'folder' || item.type === 'send') return !workList
    return !('href' in item && item.href === location.pathname)
  })
  const more = !workList && items.length > 1
  const waiting = items.filter(waitingOnOwner).length
  return (
    <>
      {items.length > 0 && (
        <section
          className="sky-ny-group sky-agent-requests"
          aria-label="Needs You"
          data-requests={waiting ? 'waiting' : 'agents'}
        >
          <h2 className="sky-ny-ghead">
            Needs You
            <span>{items.length}</span>
            {waiting > 0 && <span>{waiting} waiting on you</span>}
            {more && (
              <button type="button" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
                {expanded ? 'Show fewer' : `Show ${items.length - 1} more`}
              </button>
            )}
          </h2>
          {(more && !expanded ? items.slice(0, 1) : items).map((item) => (
            <Row key={item.id} need={item} open={review} navigate={navigate} inAgent />
          ))}
        </section>
      )}
      {shown && (
        <CodeReviewDialog
          key={shown.id}
          need={shown}
          today={needsYou.report?.today ?? ''}
          picked={null}
          navigate={navigate}
          close={closeRow}
          settled={() => {
            if (isOpen(shown.id)) closeRow()
            void needsYou.reload()
          }}
          setAside={async (how) => {
            await needsYou.setAside(shown, how)
            if (isOpen(shown.id)) closeRow()
          }}
        />
      )}
    </>
  )
}
