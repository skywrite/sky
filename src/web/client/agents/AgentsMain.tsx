import { Button, Loader, Menu, Modal } from '@mantine/core'
import { useEffect, useState } from 'react'
import type { SessionRef } from '#lib/agents/builderSession.ts'
import type { AgentAction, AgentBrief, AgentsReport, AgentSetup, AgentSummary } from '#lib/agents/types.ts'
import { epochMillisecondsNow } from '#universal/dates/nbdt/mod.ts'
import type { Selection } from '../../../service/handler/collections/types.ts'
import { request as collectionRequest } from '../collections/api.ts'
import { EmbeddedAgentMoney } from '../money/EmbeddedAgentMoney.tsx'
import { useHideAmounts } from '../money/request.ts'
import { requestsFor } from '../needsYou/agentRequests.ts'
import type { NeedsYou } from '../needsYou/useNeedsYou.ts'
import { inPlace } from '../shell/inPlace.ts'
import { AgentApp } from './AgentApp.tsx'
import { AgentApps } from './AgentApps.tsx'
import { AgentPortrait } from './AgentPortrait.tsx'
import { AgentRequests } from './AgentRequests.tsx'
import { Assignments } from './Assignments.tsx'
import { clearDraft } from './builder/draft.ts'
import { SetupHistory } from './builder/SetupHistory.tsx'
import type { Handoff } from './builder/work.ts'
import { DeleteAgentDialog } from './DeleteAgentDialog.tsx'
import { pending, restartBlock, vmRunning } from './lifecycle.ts'
import { Maintenance } from './Maintenance.tsx'
import { NewAgent } from './NewAgent.tsx'
import { Repositories } from './Repositories.tsx'
import { request } from './request.ts'
import {
  AGENTS_HREF,
  agentHref,
  agentSettingsHref,
  agentWorkHref,
  agentTabs,
  newAgentHref,
  type AgentRoute,
  type AgentSettingsSection,
  type AgentTab,
} from './routes.ts'
import { AgentSettings } from './settings/AgentSettings.tsx'
import './AgentsMain.css'

const labels = {
  running: 'Running',
  starting: 'Starting',
  restarting: 'Restarting',
  failed: 'Needs attention',
  degraded: 'Needs attention',
  stopped: 'Stopped',
  stopping: 'Stopping',
}
const clock = (timeZone: string) => new Intl.DateTimeFormat('sv-SE', { timeZone, hour: '2-digit', minute: '2-digit' })
const needsHelp = (a: AgentSummary) =>
  a.maintenance?.some((item) => item.state === 'decision' || item.state === 'blocked')
const hostBrowser = ['localhost', '127.0.0.1', '[::1]'].includes(location.hostname)

function State({ agent }: { agent: AgentSummary }) {
  const status = agent.status === 'running' && needsHelp(agent) ? 'degraded' : agent.status
  return (
    <span className="sky-agent-state" data-status={status}>
      {pending(agent) ? <Loader size={15} /> : <i />}
      {labels[status]}
    </span>
  )
}

function AgentPage({
  agent: a,
  needsYou,
  search,
  tab,
  selected,
  section,
  control,
  refresh,
  remove,
  busy,
  available,
  navigate,
}: {
  agent: AgentSummary
  needsYou: NeedsYou
  search: string
  tab: AgentTab
  selected: string | null
  section: AgentSettingsSection | null
  refresh: () => void
  control: (action: AgentAction) => void
  remove: (agent: AgentSummary) => void
  busy: boolean
  available: boolean
  navigate: (path: string, replace?: boolean) => void
}) {
  const [confirm, setConfirm] = useState<{ opened: boolean; action: 'stop' | 'restart'; revision?: number }>({
    opened: false,
    action: 'stop',
  })
  const ask = (action: 'stop' | 'restart') => setConfirm({ opened: true, action, revision: a.revision })
  const close = () => setConfirm({ ...confirm, opened: false })
  const ready = a.status === 'running' || a.status === 'degraded'
  const restart = confirm.action === 'restart'
  const restartBlocked = restartBlock(a)
  const changed = restart && confirm.revision !== a.revision
  const url = 'http://127.0.0.1:' + a.port + '/'
  const view = agentTabs[tab]
  const showOffline = !ready && view !== 'Settings' && view !== 'Money' && view !== 'Needs You' && view !== 'Apps'
  const requests = requestsFor(a, needsYou.report?.items ?? [])
  const limited = requests.flatMap((row) => (row.limit ? [row.limit] : []))
  const showingLimit =
    view === 'Needs You' ||
    view === 'Heartbeat' ||
    (view === 'Work' && (!selected || limited.some((item) => item.id === selected)))
  const limitHref = limited.length === 1 ? agentWorkHref(a.key, limited[0].id) : agentHref(a.key, 'work')
  const [hideAmounts] = useHideAmounts()
  useEffect(() => {
    if (view === 'Money') document.title = ['sky', 'Money', a.name, 'Agents'].join(' · ')
  }, [view, a.name])
  const maintenanceHref = agentSettingsHref(a.key, 'software')
  return (
    <>
      <header className="sky-agent-title">
        <AgentPortrait agent={a} size={76} preview />
        <div>
          <h1>{a.name}</h1>
          <div className="sky-agent-role">
            {a.role}
            <State agent={a} />
            {ready && limited.length > 0 && !showingLimit && (
              <a
                className="sky-agent-limit-link"
                href={limitHref}
                onClick={(event) => inPlace(event, () => navigate(limitHref))}
              >
                {limited.length > 1 ? limited.length + ' assignments at limit' : 'Assignment at daily limit'}
              </a>
            )}
            {needsHelp(a) && ready && !(view === 'Settings' && section === 'software') && (
              <a href={maintenanceHref} onClick={(event) => inPlace(event, () => navigate(maintenanceHref))}>
                Review maintenance
              </a>
            )}
            {ready && a.restarted && epochMillisecondsNow() - a.restarted < 24 * 60 * 60_000 && (
              <span title="Sky initiated an automatic VM restart.">
                Restarted at {clock(a.timezone).format(a.restarted)}
              </span>
            )}
            {ready && !hostBrowser && (
              <span className="sky-agent-remote-hint" title="Guest notebook links bind to 127.0.0.1 on the host Mac.">
                Notebook links require local access on the host Mac
              </span>
            )}
            {a.portraitPending && <span role="status">Creating photo…</span>}
          </div>
        </div>
        <div className="sky-agent-buttons">
          {ready && hostBrowser && (
            <Button className="sky-agent-notebook" component="a" href={url} target="_blank" rel="noopener noreferrer">
              Open notebook ↗
            </Button>
          )}
          {!pending(a) && available && (
            <>
              {!vmRunning(a) && (
                <Button loading={busy} variant="primary" onClick={() => control('start')}>
                  {a.status === 'failed' && !a.down ? 'Retry setup' : 'Start agent'}
                </Button>
              )}
              {(ready || a.status === 'failed') && (
                <Menu position="bottom-end">
                  <Menu.Target>
                    <Button size="sm" aria-label="Agent actions" disabled={busy}>
                      ···
                    </Button>
                  </Menu.Target>
                  <Menu.Dropdown>
                    {view !== 'Settings' && (
                      <Menu.Item onClick={() => navigate(agentSettingsHref(a.key))}>Settings</Menu.Item>
                    )}
                    {vmRunning(a) && section !== 'machine' && (
                      <Menu.Item disabled={!!restartBlocked} title={restartBlocked} onClick={() => ask('restart')}>
                        Restart agent
                      </Menu.Item>
                    )}
                    <Menu.Item onClick={() => ask('stop')}>Stop agent</Menu.Item>
                  </Menu.Dropdown>
                </Menu>
              )}
            </>
          )}
        </div>
      </header>
      {a.restartError && (
        <p role="alert">
          Couldn’t restart {a.name}. {a.restartError}
        </p>
      )}
      <Assignments
        agent={a}
        ready={ready}
        view={view}
        selected={selected}
        navigate={navigate}
        notebook={hostBrowser ? url : undefined}
        requestCount={needsYou.report ? requests.length : undefined}
        onRequestsChanged={needsYou.reload}
      >
        {view === 'Needs You' && (
          <AgentRequests agent={a} needsYou={needsYou} requests={requests} search={search} navigate={navigate} />
        )}
      </Assignments>
      {showOffline && a.maintenance?.length ? (
        <Maintenance agent={a} ready={ready} navigate={navigate} notebook={hostBrowser && ready ? url : undefined} />
      ) : null}
      {showOffline && (
        <section className="sky-agent-info" aria-live="polite">
          <h2>{a.message}</h2>
          {pending(a) ? (
            <p>You can leave this page and return to check progress.</p>
          ) : a.removeCredentials ? (
            <p>
              SmolVM can’t start this VM while it has a direct credential. Check that shared models are on in{' '}
              <a
                href={agentSettingsHref(a.key, 'models')}
                onClick={(event) => inPlace(event, () => navigate(agentSettingsHref(a.key, 'models')))}
              >
                Settings
              </a>
              , remove the credential in a terminal, and start the agent:
              <code className="sky-agent-command">{a.removeCredentials}</code>
            </p>
          ) : a.unresponsive ? (
            <Button variant="primary" disabled={busy || !!restartBlocked} onClick={() => ask('restart')}>
              Restart agent
            </Button>
          ) : (
            <p>The notebook, data, and VM disk are saved. Start the agent to continue, or open Settings.</p>
          )}
        </section>
      )}
      {view === 'Work' && !selected && <Repositories key={view} agent={a} work />}
      {view === 'Apps' && <AgentApps agent={a} ready={ready} navigate={navigate} />}
      {view === 'Money' && <EmbeddedAgentMoney agentKey={a.key} hideAmounts={hideAmounts} navigate={navigate} />}
      {view === 'Settings' && (
        <AgentSettings
          agent={a}
          section={section}
          ready={ready}
          pending={pending(a)}
          busy={busy}
          available={available}
          control={(action) => (action === 'restart' ? ask(action) : control(action))}
          refresh={refresh}
          remove={remove}
          navigate={navigate}
          notebook={hostBrowser ? url : undefined}
        />
      )}
      <Modal opened={confirm.opened} onClose={close} centered title={(restart ? 'Restart ' : 'Stop ') + a.name + '?'}>
        <p>
          Running work will be interrupted. {restart && 'Sky will apply the saved machine size. '}
          The notebook, data and VM disk will be kept.
        </p>
        {changed && <p role="alert">Settings changed. Cancel and review the saved machine size before restarting.</p>}
        {restart && restartBlocked && <p role="alert">{restartBlocked}</p>}
        {!restart && a.hasCredentialBindings && (
          <p role="alert">
            {a.name} has direct SmolVM credentials. Sky can’t restart this VM with network controls until you remove
            those bindings. Check that any programs using them have another way to connect before stopping.
          </p>
        )}
        <div className="sky-agent-buttons">
          <Button onClick={close}>Cancel</Button>
          <Button
            variant="primary"
            disabled={busy || pending(a) || !available || (restart && (!!restartBlocked || changed))}
            onClick={() => {
              close()
              control(confirm.action)
            }}
          >
            {restart ? 'Restart agent' : 'Stop agent'}
          </Button>
        </div>
      </Modal>
    </>
  )
}

export function AgentsMain({
  route,
  needsYou,
  search,
  navigate,
  handoff,
}: {
  route: AgentRoute
  needsYou: NeedsYou
  search: string
  navigate: (path: string, replace?: boolean) => void
  handoff: Handoff
}) {
  const [report, setReport] = useState<AgentsReport | null>(null)
  const [loadError, setLoadError] = useState('')
  const [actionError, setActionError] = useState('')
  const [busy, setBusy] = useState(false)
  const [deletion, setDeletion] = useState<AgentSummary>()
  const [revision, refresh] = useState(0)
  const creating = route.kind === 'new'
  const page = route.kind === 'agent' ? route.key : ''
  const agent = page ? report?.agents.find((a) => a.key === page) : undefined
  const fallback =
    route.kind === 'agent' && route.tab === 'needs-you'
      ? 'Needs You · Agents'
      : route.kind === 'agent' && route.tab === 'apps'
        ? 'Apps · Agents'
        : 'Agents'
  const title = creating ? (report ? '' : 'New Agent') : agent ? '' : fallback
  useEffect(() => {
    setActionError('')
  }, [route.kind, page])
  useEffect(() => {
    if (title) document.title = 'sky · ' + title
  }, [title])
  useEffect(() => {
    if (busy) return
    const controller = new AbortController()
    let timer: number
    async function load() {
      let interval = 15000
      try {
        const next = await request<AgentsReport>('', { signal: controller.signal })
        if (controller.signal.aborted) return
        setReport(next)
        setLoadError('')
        if (next.agents.some(pending)) interval = 750
        else if (next.agents.some((a) => a.portraitPending)) interval = 1500
      } catch (error) {
        if (controller.signal.aborted) return
        setLoadError(error instanceof Error ? error.message : 'Could not load agents.')
      }
      if (!creating) timer = window.setTimeout(load, interval)
    }
    void load()
    return () => {
      controller.abort()
      window.clearTimeout(timer)
    }
  }, [revision, creating, busy])
  function removed(agent: AgentSummary) {
    setDeletion(undefined)
    setActionError('')
    setReport(
      (current) =>
        current && {
          ...current,
          agents: current.agents.filter((a) => a.registration !== agent.registration),
        },
    )
    if (page === agent.key) navigate(AGENTS_HREF, true)
  }
  async function submit(
    input: AgentBrief | AgentAction,
    access?: Selection & { revision: string },
    setup?: AgentSetup,
    session?: SessionRef,
  ) {
    setBusy(true)
    setActionError('')
    try {
      const creatingAgent = typeof input !== 'string'
      const result = await request<{ key: string }>(creatingAgent ? '' : '/' + page + '/' + input, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(
          creatingAgent
            ? { ...input, setup, session }
            : input === 'restart' && agent
              ? { registration: agent.registration, revision: agent.revision ?? 0 }
              : {},
        ),
      })
      if (creatingAgent) clearDraft(session)
      if (creatingAgent && access) {
        try {
          await collectionRequest('share', { ...access, recipient: { agent: result.key } })
        } catch {
          const params = new URLSearchParams({ agent: result.key, retry: '1' })
          for (const id of access.ids) params.append('id', id)
          navigate('/collections/share?' + params)
          return
        }
      }
      if (creatingAgent) navigate(agentHref(result.key))
      refresh((n) => n + 1)
    } catch (error) {
      setActionError(error instanceof Error ? error.message : 'Could not update the agent. Try again.')
    } finally {
      setBusy(false)
    }
  }
  if (agent && route.kind === 'agent' && route.tab === 'apps' && route.app) {
    return (
      <AgentApp
        key={agent.registration + '/' + route.app}
        agent={agent}
        slug={route.app}
        search={search}
        navigate={navigate}
      />
    )
  }
  const newAgent = (
    <Button variant="primary" onClick={() => navigate(newAgentHref({ step: 'outcome', fresh: true }))}>
      ＋ New agent
    </Button>
  )
  return (
    <main className="sky-main" data-conversation={creating && report ? true : undefined}>
      <div className="sky-scroll sky-agents">
        <div className="sky-agents-inner">
          {route.kind === 'agent' && (
            <a
              className="sky-agent-back"
              href={AGENTS_HREF}
              onClick={(event) => inPlace(event, () => navigate(AGENTS_HREF))}
            >
              ‹ All agents
            </a>
          )}
          {loadError && (
            <div role="alert">
              {loadError} <Button onClick={() => refresh((n) => n + 1)}>Retry</Button>
            </div>
          )}
          {report?.problems?.map((problem) => (
            <p key={problem} role="alert">
              {problem}
            </p>
          ))}
          {report && !report.available && !creating && (
            <p role="alert">
              Sky could not find SmolVM. Install SmolVM on this computer, then reload to create or run an agent.
            </p>
          )}
          {!report && !loadError && <p role="status">Loading agents…</p>}
          {actionError && !creating && <p role="alert">{actionError}</p>}
          {report &&
            (route.kind === 'new' ? (
              <NewAgent
                sessionId={route.session}
                search={search}
                handoff={handoff}
                navigate={navigate}
                report={report}
                busy={busy}
                save={submit}
                error={actionError}
              />
            ) : route.kind === 'agent' ? (
              agent ? (
                <AgentPage
                  key={agent.registration}
                  agent={agent}
                  needsYou={needsYou}
                  search={search}
                  tab={route.tab}
                  selected={route.assignment}
                  section={route.section}
                  control={submit}
                  refresh={() => refresh((n) => n + 1)}
                  remove={setDeletion}
                  busy={busy}
                  available={report.available}
                  navigate={navigate}
                />
              ) : (
                <p>Agent not found. Return to All agents to choose an existing agent.</p>
              )
            ) : (
              <>
                <header className="sky-agent-title">
                  <h1>Agents</h1>
                  {report.agents.length > 0 && newAgent}
                </header>
                {report.agents.length ? (
                  report.agents.map((a) => {
                    const href = agentHref(a.key)
                    const requests = requestsFor(a, needsYou.report?.items ?? [])
                    const count = requests.length
                    return (
                      <a
                        key={a.key}
                        className="sky-agent-row"
                        href={href}
                        onClick={(event) => inPlace(event, () => navigate(href))}
                      >
                        <AgentPortrait agent={a} />
                        <span>
                          <strong>{a.name}</strong>
                          <small>{a.role}</small>
                          {requests.some((r) => r.limit) && (
                            <small className="sky-agent-limit-link">Assignment at daily limit</small>
                          )}
                          {count > 0 && (
                            <span className="sky-agent-request-count">
                              {count === 1 ? '1 request' : count + ' requests'}
                            </span>
                          )}
                        </span>
                        <State agent={a} />
                        <span aria-hidden="true">›</span>
                      </a>
                    )
                  })
                ) : (
                  <div className="sky-agent-empty">
                    <h2>Create your first agent</h2>
                    <p>
                      Give someone an ongoing responsibility. Your agent learns from your decisions and keeps its own
                      notebook.
                    </p>
                    {newAgent}
                  </div>
                )}
                <SetupHistory navigate={navigate} />
              </>
            ))}
        </div>
      </div>
      {deletion && (
        <DeleteAgentDialog
          agent={deletion}
          busy={busy}
          setBusy={setBusy}
          onClose={() => setDeletion(undefined)}
          onRemoved={removed}
        />
      )}
    </main>
  )
}
