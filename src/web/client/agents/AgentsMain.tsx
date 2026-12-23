import { Button, Group, Loader, Menu, Modal } from '@mantine/core'
import { useEffect, useState } from 'react'
import type { SessionRef } from '#lib/agents/builderSession.ts'
import type { AgentAction, AgentBrief, AgentsReport, AgentSetup, AgentSummary } from '#lib/agents/types.ts'
import { epochMillisecondsNow } from '#universal/dates/nbdt/mod.ts'
import type { Selection } from '../../../service/handler/collections/types.ts'
import { AgentCollections } from '../collections/AgentCollections.tsx'
import { request as collectionRequest } from '../collections/api.ts'
import { renderStatic } from '../editor/wysiwyg/render.ts'
import { RenderedHtml } from '../lib/renderedHtml.tsx'
import { inPlace } from '../shell/inPlace.ts'
import { AgentPortrait } from './AgentPortrait.tsx'
import { Assignments } from './Assignments.tsx'
import { clearDraft } from './builder/draft.ts'
import { SetupHistory } from './builder/SetupHistory.tsx'
import type { Handoff } from './builder/work.ts'
import { DeleteAgentDialog } from './DeleteAgentDialog.tsx'
import { Maintenance } from './Maintenance.tsx'
import { NewAgent } from './NewAgent.tsx'
import { portrait } from './pictures.ts'
import { request } from './request.ts'
import { AGENTS_HREF, agentHref, newAgentHref, type AgentRoute, type AgentTab } from './routes.ts'
import { SharedModels } from './SharedModels.tsx'
import { Software } from './Software.tsx'
import './AgentsMain.css'

const labels = {
  running: 'Running',
  starting: 'Starting',
  failed: 'Needs attention',
  degraded: 'Needs attention',
  stopped: 'Stopped',
  stopping: 'Stopping',
}
const clock = (timeZone: string) => new Intl.DateTimeFormat('sv-SE', { timeZone, hour: '2-digit', minute: '2-digit' })
const pending = (a: AgentSummary) => a.status === 'starting' || a.status === 'stopping'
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

const viewOf: Record<AgentTab, 'Chat' | 'Work' | 'Activity' | 'Profile'> = {
  chat: 'Chat',
  work: 'Work',
  activity: 'Activity',
  profile: 'Profile',
}

function Profile({
  agent: a,
  tab,
  selected,
  control,
  remove,
  busy,
  available,
  navigate,
}: {
  agent: AgentSummary
  tab: AgentTab
  selected: string | null
  control: (action: AgentAction) => void
  remove: (agent: AgentSummary) => void
  busy: boolean
  available: boolean
  navigate: (path: string) => void
}) {
  const [confirm, ask] = useState(false)
  const photo = portrait(a)
  const ready = a.status === 'running' || a.status === 'degraded'
  const url = 'http://127.0.0.1:' + a.port + '/'
  const view = viewOf[tab]
  return (
    <>
      <header className="sky-agent-title">
        <AgentPortrait agent={a} size={76} preview />
        <div>
          <h1>{a.name}</h1>
          <div className="sky-agent-role">
            {a.role}
            <State agent={a} />
            {needsHelp(a) && ready && view !== 'Profile' && (
              <a
                href={agentHref(a.key, 'profile')}
                onClick={(event) => inPlace(event, () => navigate(agentHref(a.key, 'profile')))}
              >
                Review maintenance
              </a>
            )}
            {ready && a.restarted && epochMillisecondsNow() - a.restarted < 24 * 60 * 60_000 && (
              <span title="Sky initiated an automatic VM restart.">
                Restarted at {clock(a.timezone).format(a.restarted)}
              </span>
            )}
            {a.portraitPending && <span role="status">Creating photo…</span>}
          </div>
        </div>
        <div className="sky-agent-buttons">
          {ready && hostBrowser && (
            <Button component="a" href={url} target="_blank" rel="noopener noreferrer">
              Open notebook ↗
            </Button>
          )}
          {!pending(a) && available && (
            <>
              {!ready && (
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
                    {view !== 'Profile' && (
                      <Menu.Item onClick={() => navigate(agentHref(a.key, 'profile'))}>View profile</Menu.Item>
                    )}
                    <Menu.Item onClick={() => ask(true)}>Stop agent</Menu.Item>
                  </Menu.Dropdown>
                </Menu>
              )}
            </>
          )}
        </div>
      </header>
      <Assignments
        agent={a}
        ready={ready}
        view={view}
        selected={selected}
        navigate={navigate}
        notebook={hostBrowser ? url : undefined}
      />
      {(view === 'Profile' || !ready) && a.maintenance?.length ? (
        <Maintenance agent={a} ready={ready} navigate={navigate} notebook={hostBrowser && ready ? url : undefined} />
      ) : null}
      <section className="sky-agent-info" aria-live="polite" hidden={ready && view !== 'Profile'}>
        <Group justify="space-between">
          <h2>{ready ? 'Private workspace' : a.message}</h2>
          <Button variant="danger" disabled={busy || pending(a)} onClick={() => remove(a)}>
            Delete agent
          </Button>
        </Group>
        {ready ? (
          <>
            <p>
              {a.status === 'degraded'
                ? a.message
                : 'Sky is running in a separate VM with its own notebook and browser profile.'}
            </p>
            <p>
              {hostBrowser ? 'Local address' : 'Open this address on the Sky host'} · {url}
            </p>
          </>
        ) : (
          pending(a) && <p>You can leave this page and return to check progress.</p>
        )}
        <p>Time zone · {a.timezone}</p>
        {!ready && a.removeCredentials && (
          <p>
            SmolVM can’t start this VM while it has a direct credential. Check that shared models are on in Profile,
            remove the credential in a terminal, and start the agent:
            <code className="sky-agent-command">{a.removeCredentials}</code>
          </p>
        )}
        {ready && a.browserSetup === 'installing' && <p role="status">Chat is available while Chromium installs.</p>}
        {ready && a.browserSetup === 'failed' && (
          <p role="alert">
            Chromium setup didn’t finish for {a.name}. Chat is still available. Stop and start the agent to retry
            browser setup.
          </p>
        )}
        {ready && !photo && a.portraitRequested && !a.portraitPending && (
          <p role="alert">
            Sky couldn’t generate the profile photo. Check your image provider settings. The agent is using an initial.
          </p>
        )}
        {photo && (
          <Button component="a" href={photo.src} download={photo.download}>
            Download photo
          </Button>
        )}
      </section>
      {view === 'Profile' && <SharedModels key={a.key} agent={a} />}
      {view === 'Profile' && <Software key={a.registration} agent={a} />}
      {view === 'Profile' && <AgentCollections agent={a.key} navigate={navigate} />}
      <div className="sky-agent-brief" hidden={view !== 'Profile'}>
        <h2>Starting brief</h2>
        <p>
          Saved to <code>me/about.md</code> at creation.{' '}
          {ready && hostBrowser ? (
            <a href={url + 'settings/about-me'} target="_blank" rel="noopener noreferrer">
              Edit {a.name}’s current profile ↗
            </a>
          ) : (
            'Edit the profile in the agent’s own Sky under Settings → About me.'
          )}
        </p>
        {(
          [
            ...(a.outcome ? [['Ownership', a.outcome] as const] : []),
            ['Responsibilities', a.responsibilities],
            ['Success criteria', a.success],
            ['Personality', a.personality],
          ] as const
        ).map(([label, value]) => (
          <section key={label}>
            <h3>{label}</h3>
            <RenderedHtml className="sky-body sky-rendered" html={renderStatic(value)} />
          </section>
        ))}
      </div>
      <Modal opened={confirm} onClose={() => ask(false)} centered title={'Stop ' + a.name + '?'}>
        <p>Running work will be interrupted. The notebook, data and VM disk will be kept.</p>
        <div className="sky-agent-buttons">
          <Button onClick={() => ask(false)}>Cancel</Button>
          <Button
            variant="primary"
            onClick={() => {
              ask(false)
              control('stop')
            }}
          >
            Stop agent
          </Button>
        </div>
      </Modal>
    </>
  )
}

export function AgentsMain({
  route,
  search,
  navigate,
  handoff,
}: {
  route: AgentRoute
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
  const title = creating ? (report ? '' : 'New agent') : agent ? '' : 'Agents'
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
        body: JSON.stringify(creatingAgent ? { ...input, setup, session } : {}),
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
                <Profile
                  key={agent.registration}
                  agent={agent}
                  tab={route.tab}
                  selected={route.assignment}
                  control={submit}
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
