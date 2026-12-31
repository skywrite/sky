import type { AgentSummary } from '#lib/agents/types.ts'
import type { Need } from '../../../service/handler/needsYou/types.ts'
import { requestSections } from '../needsYou/agentRequests.ts'
import { NeedDialog } from '../needsYou/NeedDialog.tsx'
import { OffPageRows } from '../needsYou/OffPageRows.tsx'
import { Quiet } from '../needsYou/Quiet.tsx'
import { Row } from '../needsYou/Row.tsx'
import type { NeedsYou } from '../needsYou/useNeedsYou.ts'
import { useOpenRow } from '../needsYou/useOpenRow.ts'
import { RequestHistory } from './RequestHistory.tsx'
import { agentHref } from './routes.ts'
import './AgentRequests.css'

/** Both views share the same outstanding revisions, actions and count. Only the grouping differs. */
export function AgentRequests({
  agent,
  requests,
  needsYou,
  search,
  navigate,
}: {
  agent: AgentSummary
  requests: Need[]
  needsYou: NeedsYou
  search: string
  navigate: (path: string, replace?: boolean) => void
}) {
  const { report, reload, unread } = needsYou
  const open = new URLSearchParams(search).get('request')
  const list = agentHref(agent.key, 'needs-you')
  const { shown, openRow, closeRow, isOpen } = useOpenRow({
    open,
    live: requests.filter((item) => item.type !== 'page'),
    list,
    hrefOf: (id) => list + '?request=' + encodeURIComponent(id),
    keep: (need) => need.type !== 'browser' || requests.some((row) => row.id === need.id),
    navigate,
  })
  const online = agent.status === 'running' || agent.status === 'degraded'
  const problem = report?.failed.find((entry) => entry.href === agentHref(agent.key) || entry.source === 'Agents')
  const aside = report?.aside.filter((row) => row.agent === agent.key && row.registration === agent.registration) ?? []
  return (
    <section className="sky-agent-requests" aria-label="Needs You">
      {(unread || problem) && (
        <p role="alert">
          {problem?.says ?? 'Sky couldn’t load requests for ' + agent.name + '.'}{' '}
          <Quiet small onClick={reload}>
            Try again
          </Quiet>
        </p>
      )}
      {!report && !unread && <p role="status">Checking requests…</p>}
      {!online && (
        <p role="status">{agent.name} is offline. Showing the last known requests. Reconnect to check for updates.</p>
      )}
      {report && !problem && open && !shown && (
        <p role="status">
          This request isn’t on the current list.{' '}
          <Quiet small onClick={closeRow}>
            Close
          </Quiet>
        </p>
      )}
      {report && online && !problem && !requests.length && (
        <p role="status">{agent.name} has no open requests for you.</p>
      )}
      {requestSections(requests).map(({ title, items }) => (
        <section
          key={title}
          className="sky-ny-group"
          data-requests={title === 'Ready for Review' ? 'reviews' : undefined}
        >
          <h2 className="sky-ny-ghead">
            {title} <span>{items.length}</span>
          </h2>
          {items.map((item) => (
            <Row
              reload={reload}
              key={item.id}
              need={item}
              open={(row) => openRow(row.id)}
              navigate={navigate}
              inAgent
            />
          ))}
        </section>
      ))}
      {aside.length > 0 && (
        <details>
          <summary>Set Aside ({aside.length})</summary>
          <OffPageRows rows={aside} back="Bring back" bringBack={needsYou.bringBack} navigate={navigate} />
        </details>
      )}
      <RequestHistory
        agent={agent}
        navigate={navigate}
        refresh={JSON.stringify(requests.map(({ id, version }) => [id, version]))}
      />
      {shown && (
        <NeedDialog
          key={shown.id}
          need={shown}
          today={report?.today ?? ''}
          waiting={[]}
          select={() => {}}
          picked={null}
          navigate={navigate}
          close={closeRow}
          settled={() => {
            if (isOpen(shown.id)) closeRow()
            void reload()
          }}
          setAside={async (how) => {
            await needsYou.setAside(shown, how)
            if (isOpen(shown.id)) closeRow()
          }}
        />
      )}
    </section>
  )
}
