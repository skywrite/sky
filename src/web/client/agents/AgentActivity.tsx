import { ActionIcon, Button, Drawer, Group, Menu, Modal, TextInput } from '@mantine/core'
import { Fragment, useEffect, useRef, useState, type ReactNode } from 'react'
import type { ActivityPage, ActivityQuery, Category } from '#lib/agents/broker/activity.ts'
import type { Activity } from '#lib/agents/broker/protocol.ts'
import type { AgentSummary } from '#lib/agents/types.ts'
import { epochMillisecondsNow } from '#universal/dates/nbdt/mod.ts'
import { useNarrowLayout } from '../shell/useNarrowLayout.ts'
import { ActivityDetails } from './ActivityDetails.tsx'
import { ActivityIcon } from './ActivityIcon.tsx'
import { ActivityNetwork } from './ActivityNetwork.tsx'
import {
  clock,
  describe,
  destinationName,
  flags,
  periods,
  reasons,
  sources,
  type IconName,
  type Filter,
  type Focus,
} from './activityPresentation.ts'
import { Monitoring } from './Monitoring.tsx'
import { request } from './request.ts'
import { agentSettingsHref } from './routes.ts'
import './AgentActivity.css'

type Props = { agent: AgentSummary; navigate: (path: string) => void }
type Grouping = 'highlights' | 'all' | Activity['source']
type View = {
  period: ActivityQuery['period']
  group: Grouping
  text: string
  before?: string
  selection?: { label: string; fields: Filter }
}
const initial: View = { period: 'today', group: 'highlights', text: '' }
const groups = { highlights: 'Highlights', all: 'All events', ...sources }
const messaging: [Category, string][] = [
  ['sends', 'Messages accepted'],
  ['reads', 'Read requests'],
]
type Detail = 'network' | 'monitoring' | { event: Activity; missing: boolean }
type PopupProps = { title: string; children: ReactNode; onClose: () => void }

function Popup({ title, children, onClose }: PopupProps) {
  const phone = useNarrowLayout()
  const props = { title, opened: true, onClose, closeButtonProps: { 'aria-label': 'Close details' } }
  const body = <div className="sky-activity-popup">{children}</div>
  return phone ? (
    <Drawer {...props} position="bottom" size="auto">
      {body}
    </Drawer>
  ) : (
    <Modal {...props} size={590}>
      {body}
    </Modal>
  )
}

function StatusList({ report: r }: { report: ActivityPage }) {
  const recent = r.heartbeat && epochMillisecondsNow() - r.heartbeat < 30000
  const states = [
    ['Broker', r.settings.paused ? 'Paused' : r.connected ? 'Connected' : 'Offline'],
    [
      'Mac network',
      !r.network
        ? 'Off'
        : r.settings.paused
          ? 'Paused'
          : { block: 'Blocking', restrict: 'Restricted', observe: 'Observing' }[r.settings.network],
    ],
    ['Linux processes', !r.settings.monitor ? 'Off' : recent ? 'Sampling' : 'Waiting'],
    ['AI review', r.settings.auditor ? 'On' : 'Off'],
  ]
  return (
    <dl className="sky-activity-status">
      {states.map(([label, value]) => (
        <div key={label}>
          <dt>{label}</dt>
          <dd data-state={value}>{value}</dd>
        </div>
      ))}
    </dl>
  )
}

function Attention({ report, focus }: { report: ActivityPage; focus: Focus }) {
  const items = flags(report)
  if (!items.length) return null
  const count = items.reduce((n, [key]) => n + report.counts[key], 0)
  return (
    <Menu position="bottom-start" width={256}>
      <Menu.Target>
        <button className="sky-activity-concerns">
          <ActivityIcon name="warning" size={17} />
          {count.toLocaleString()} to check
        </button>
      </Menu.Target>
      <Menu.Dropdown>
        <Menu.Label>Needs Attention</Menu.Label>
        {items.map(([category, label]) => (
          <Menu.Item key={category} rightSection={report.counts[category]} onClick={() => focus(label, { category })}>
            {label}
          </Menu.Item>
        ))}
      </Menu.Dropdown>
    </Menu>
  )
}

function Overview({ report: r, open, focus }: { report: ActivityPage; open: (d: Detail) => void; focus: Focus }) {
  const destinationCount = r.destinationCount.toLocaleString()
  return (
    <aside className="sky-activity-overview" aria-label="Activity overview">
      <div>
        <button className="sky-activity-heading" onClick={() => open('network')} aria-label="Network Destinations">
          Network <ActivityIcon name="right" size={16} />
        </button>
        <p>
          {r.destinationCount
            ? destinationCount + (r.destinationCount === 1 ? ' destination' : ' destinations')
            : 'No destinations recorded'}
          {r.counts.denied > 0 && (
            <span className="sky-activity-blocked">
              {' '}
              · {r.counts.denied.toLocaleString()} {r.counts.denied === 1 ? 'request' : 'requests'} blocked
            </span>
          )}
        </p>
        {r.destinations.slice(0, 3).map((d) => (
          <button
            key={d.address}
            className="sky-activity-preview"
            onClick={() => focus(d.address, { endpoint: d.address })}
            aria-label={'Inspect ' + d.address}
          >
            <ActivityIcon name="network" size={18} />
            <span>
              <strong>{destinationName(d)}</strong>
              <small>
                {d.hints[0]
                  ? 'Host hint · ' + d.hints[0]
                  : d.processes[0]
                    ? 'Linux · ' + d.processes[0]
                    : d.address.slice(0, 3)}
              </small>
            </span>
            {d.denied > 0 ? (
              <span className="sky-activity-blocked">{d.denied} blocked</span>
            ) : d.newAddress ? (
              <em>New</em>
            ) : null}
          </button>
        ))}
        {r.destinationCount > 3 && (
          <button className="sky-activity-link" onClick={() => open('network')}>
            All destinations
          </button>
        )}
      </div>
      <div>
        <button className="sky-activity-heading" onClick={() => open('monitoring')}>
          Monitoring <ActivityIcon name="right" size={16} />
        </button>
        <StatusList report={r} />
      </div>
      {!!(r.counts.sends + r.counts.reads) && (
        <div>
          <h3>Messaging</h3>
          {messaging.map(([category, label]) => (
            <button className="sky-activity-stat" key={category} onClick={() => focus(label, { category })}>
              {label}
              <strong>{r.counts[category]}</strong>
            </button>
          ))}
        </div>
      )}
    </aside>
  )
}

type FeedProps = {
  report: ActivityPage
  view: View
  focus: Focus
  open: (value: Detail) => void
  highlights: boolean
  unfiltered: () => void
}
const background: [Category, IconName, string, string][] = [
  ['allowed', 'network', 'TCP request allowed', 'TCP requests allowed'],
  ['sockets', 'linux', 'Linux socket sample', 'Linux socket samples'],
  ['processes', 'linux', 'Linux process sample', 'Linux process samples'],
]
function Feed({ report: r, view, focus, open, highlights, unfiltered }: FeedProps) {
  const { day, time, full } = clock(r.timezone)
  const fields = view.selection?.fields
  const chronological = !!(fields?.trace || fields?.turn) && !r.before && !view.before
  const events = chronological ? r.events.toReversed() : r.events
  const routine = highlights && !view.before ? background.filter(([key]) => r.counts[key]) : []
  if (!events.length && !routine.length) {
    const filtered = view.text || view.selection || view.before || view.group !== 'highlights'
    return (
      <div className="sky-activity-empty">
        <ActivityIcon name={filtered ? 'search' : 'monitor'} size={27} />
        <h3>{filtered ? 'No matching events' : 'No activity yet'}</h3>
        <p>
          {filtered
            ? 'Try another search or a longer time period.'
            : 'Requests, approvals and network activity will appear here.'}
        </p>
        {filtered || view.period !== 'all' ? (
          <Button onClick={unfiltered}>{filtered ? 'Clear filters' : 'See all history'}</Button>
        ) : (
          <Button onClick={() => open('monitoring')}>Check monitoring</Button>
        )}
      </div>
    )
  }
  return (
    <>
      {chronological && events.length > 1 && <p>Oldest first</p>}
      <ol className="sky-activity-feed">
        {events.map((e, i) => {
          const missing = r.missingOutcomes.includes(e.id)
          const item = describe(e, missing, highlights ? r.counts : undefined)
          const start = !i || day(events[i - 1].at) !== day(e.at)
          const end = i === events.length - 1 || day(events[i + 1].at) !== day(e.at)
          return (
            <li key={e.id}>
              {start && view.period !== 'today' && <h3>{day(e.at)}</h3>}
              <button
                className="sky-activity-entry"
                data-last={end}
                data-tone={item.tone}
                onClick={() =>
                  item.category
                    ? focus(item.category === 'denied' ? 'Blocked TCP requests' : 'Monitoring warnings', {
                        category: item.category,
                      })
                    : open({ event: e, missing })
                }
              >
                <span className="sky-activity-glyph">
                  <ActivityIcon name={item.icon} />
                </span>
                <span className="sky-activity-copy">
                  <strong>{item.title}</strong>
                  <span>{item.context}</span>
                </span>
                <time title={full(e.at) + ' · ' + r.timezone}>{time(e.at)}</time>
              </button>
            </li>
          )
        })}
      </ol>
      {routine.length > 0 && (
        <div className="sky-activity-background">
          <h3>Background Activity</h3>
          {routine.map(([category, icon, singular, plural]) => {
            const n = r.counts[category]
            const label = n.toLocaleString() + ' ' + (n === 1 ? singular : plural)
            return (
              <button key={category} onClick={() => focus(plural, { category })}>
                <ActivityIcon name={icon} size={17} />
                {label}
                <ActivityIcon name="right" size={15} />
              </button>
            )
          })}
        </div>
      )}
    </>
  )
}

export function AgentActivity({ agent, navigate }: Props) {
  const [loaded, setLoaded] = useState<{ report: ActivityPage; feedPath: string; url: string }>()
  const [view, setView] = useState(initial)
  const [back, setBack] = useState<View[]>([])
  const [searching, setSearching] = useState(false)
  const [detail, open] = useState<Detail>()
  const [offset, page] = useState(0)
  const [network, setNetwork] = useState<ActivityQuery['network']>('all')
  const [busy, setBusy] = useState(false)
  const [problem, warn] = useState('')
  const [error, fail] = useState('')
  const timeline = useRef<HTMLElement>(null)
  const scroll = useRef(false)
  const { period, group, text, selection, before } = view
  const highlights = group === 'highlights' && !selection && !text.trim()
  const query = new URLSearchParams({ period, feed: highlights ? 'highlights' : 'all', ...selection?.fields })
  if (group !== 'all' && group !== 'highlights') query.set('source', group)
  if (text.trim()) query.set('q', text.trim())
  if (before) query.set('before', before)
  const base = '/' + agent.key
  const feedPath = base + '/activity?' + query
  if (detail === 'network' && (network !== 'all' || offset)) {
    query.set('network', network)
    query.set('offset', String(offset))
  }
  const url = base + '/activity?' + query
  useEffect(() => {
    if (loaded?.url === url && scroll.current) {
      if ((timeline.current?.getBoundingClientRect().top ?? 0) < 0) timeline.current?.scrollIntoView({ block: 'start' })
      scroll.current = false
    }
  }, [loaded, url, view])
  useEffect(() => {
    const controller = new AbortController()
    let timer: number
    async function refresh() {
      try {
        const data = await request<ActivityPage>(url, { signal: controller.signal })
        if (controller.signal.aborted) return
        if (data.registration !== agent.registration)
          throw new Error('This agent changed. Reopen the agent to see its activity.')
        setLoaded({ report: data, feedPath, url })
        warn('')
      } catch (e) {
        if (!controller.signal.aborted) warn((e as Error).message)
      }
      if (!controller.signal.aborted) timer = window.setTimeout(refresh, 20000)
    }
    timer = window.setTimeout(refresh, text ? 250 : 0)
    return () => {
      controller.abort()
      window.clearTimeout(timer)
    }
  }, [url, feedPath, text, busy, agent.registration])
  async function review() {
    setBusy(true)
    fail('')
    try {
      await request(base + '/broker?receipt=1', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'audit', registration: agent.registration }),
      })
    } catch (e) {
      fail((e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  function close() {
    open(undefined)
    setNetwork('all')
    page(0)
    fail('')
  }
  function reset(next: View) {
    setView(next)
    setBack([])
    setSearching(false)
    scroll.current = true
  }
  const focus: Focus = (label, fields, all) => {
    close()
    setBack((trail) => [...trail.slice(-9), view])
    setSearching(false)
    setView({ period: all ? 'all' : period, selection: { label, fields }, group: 'all', text: '' })
    scroll.current = true
  }
  function previous() {
    const prior = back.at(-1) ?? { ...initial, period }
    setView(prior)
    setBack(back.slice(0, -1))
    setSearching(!!prior.text)
    scroll.current = true
  }
  const r = loaded?.report
  const activeGroup = group === 'highlights' && !highlights ? 'all' : group
  const reason = selection?.fields.category && reasons[selection.fields.category]
  const title =
    detail === 'monitoring'
      ? 'Monitoring'
      : detail === 'network'
        ? 'Network Destinations'
        : detail && describe(detail.event, detail.missing).title
  const loading = loaded?.feedPath !== feedPath
  const sampled = !!(r?.settings.monitor && r.heartbeat && epochMillisecondsNow() - r.heartbeat < 30000)
  return (
    <section className="sky-activity" aria-label="Broker activity">
      <section className="sky-activity-timeline" ref={timeline} aria-busy={loading}>
        <div className="sky-activity-toolbar">
          <Menu position="bottom-start" width={190}>
            <Menu.Target>
              <button className="sky-activity-period" aria-label={'Activity period, ' + periods[period]}>
                {periods[period]} <ActivityIcon name="down" size={16} />
              </button>
            </Menu.Target>
            <Menu.Dropdown>
              {Object.entries(periods).map(([value, label]) => (
                <Menu.Item
                  key={value}
                  rightSection={period === value ? <ActivityIcon name="check" size={15} /> : null}
                  onClick={() => setView({ ...view, before: undefined, period: value as View['period'] })}
                >
                  {label}
                </Menu.Item>
              ))}
              {r && <Menu.Label>{r.timezone}</Menu.Label>}
            </Menu.Dropdown>
          </Menu>
          {r && (
            <div className="sky-activity-shortcuts">
              <button className="sky-activity-shortcut" onClick={() => open('network')}>
                <ActivityIcon name="network" size={17} />
                Network
              </button>
              <button
                className="sky-activity-shortcut"
                data-partial={!r.network || !sampled || !r.connected}
                onClick={() => open('monitoring')}
              >
                <ActivityIcon name="monitor" size={17} />
                Monitoring
              </button>
              {!selection && <Attention report={r} focus={focus} />}
            </div>
          )}
          <div className="sky-activity-tools">
            <Menu position="bottom-end" width={235}>
              <Menu.Target>
                <button className="sky-activity-filter" aria-label={'Filter activity, ' + groups[activeGroup]}>
                  <ActivityIcon name="filter" size={18} />
                  {groups[activeGroup]}
                </button>
              </Menu.Target>
              <Menu.Dropdown>
                {Object.entries(groups).map(([key, label]) => (
                  <Fragment key={key}>
                    {key === 'work' && <Menu.Label>Source</Menu.Label>}
                    <Menu.Item
                      rightSection={key === activeGroup ? <ActivityIcon name="check" size={16} /> : null}
                      onClick={() =>
                        key === 'highlights'
                          ? reset({ ...initial, period })
                          : setView({ ...view, group: key as Grouping, before: undefined })
                      }
                    >
                      {label}
                    </Menu.Item>
                  </Fragment>
                ))}
                {r && !!(r.counts.sends + r.counts.reads) && (
                  <>
                    <Menu.Label>Messages · {periods[period]}</Menu.Label>
                    {messaging.map(([category, label]) => (
                      <Menu.Item
                        key={category}
                        rightSection={r.counts[category]}
                        onClick={() => focus(label, { category })}
                      >
                        {label}
                      </Menu.Item>
                    ))}
                  </>
                )}
              </Menu.Dropdown>
            </Menu>
            <ActionIcon
              aria-label={searching ? 'Close search' : 'Search activity'}
              onClick={() => {
                setSearching(!searching)
                if (searching) setView({ ...view, text: '', before: undefined })
              }}
            >
              <ActivityIcon name={searching ? 'close' : 'search'} size={21} />
            </ActionIcon>
          </div>
        </div>
        {searching && (
          <TextInput
            autoFocus
            aria-label="Search activity"
            placeholder="Search activity in this period"
            maxLength={200}
            value={text}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                setSearching(false)
                setView({ ...view, text: '', before: undefined })
              }
            }}
            onChange={(e) => setView({ ...view, text: e.currentTarget.value, before: undefined })}
          />
        )}
        {selection && (
          <div className="sky-activity-context">
            <button onClick={previous} aria-label="Back to previous activity">
              <ActivityIcon name="back" size={17} />
              {selection.label}
            </button>
            <ActionIcon aria-label="Clear filters" onClick={() => reset(initial)}>
              <ActivityIcon name="close" size={17} />
            </ActionIcon>
          </div>
        )}
        {reason && <p>{reason}</p>}
        {selection?.fields.turn && <p>Sky links broker actions here using the request ID supplied by the agent.</p>}
        {problem && (
          <p role="alert">
            {problem}
            {r && !loading ? ' Showing the last available report.' : ''}
          </p>
        )}
        {r?.partial && (
          <p role="status">
            Summary limited to {r.total.toLocaleString()} records. Use All events for the complete history.
          </p>
        )}
        {loading || !r ? (
          !problem && <p>Loading activity…</p>
        ) : (
          <>
            <Feed
              report={r}
              view={view}
              open={open}
              focus={focus}
              highlights={highlights}
              unfiltered={() => reset({ ...initial, period: highlights && !before ? 'all' : period })}
            />
            <Group>
              {r.before && (
                <Button
                  onClick={() => {
                    setView({ ...view, before: r.before })
                    scroll.current = true
                  }}
                >
                  Earlier events
                </Button>
              )}
              {before && (
                <Button
                  onClick={() => {
                    setView({ ...view, before: undefined })
                    scroll.current = true
                  }}
                >
                  Most recent
                </Button>
              )}
            </Group>
          </>
        )}
      </section>
      {r && <Overview report={r} open={open} focus={focus} />}
      {r && detail && title && (
        <Popup title={title} onClose={close}>
          {problem && <p role="alert">{problem}</p>}
          {detail === 'network' ? (
            <ActivityNetwork
              report={r}
              loading={loaded.url !== url}
              focus={focus}
              period={period}
              filter={network}
              offset={offset}
              change={(value, n) => {
                setNetwork(value)
                page(n)
              }}
            />
          ) : detail === 'monitoring' ? (
            <>
              <StatusList report={r} />
              <Monitoring agent={agent} report={r} />
              <p>
                {r.heartbeat
                  ? 'Last heartbeat · ' + clock(r.timezone).full(r.heartbeat) + ' ' + r.timezone
                  : 'No current heartbeat'}
              </p>
              {r.audited && (
                <p>
                  Last AI review · {clock(r.timezone).full(r.audited)} {r.timezone}
                </p>
              )}
              {error && <p role="alert">{error}</p>}
              <Group>
                <Button variant="primary" onClick={() => navigate(agentSettingsHref(agent.key, 'security'))}>
                  Manage in Settings
                </Button>
                {r.settings.auditor && (
                  <Button loading={busy} onClick={review}>
                    Review now
                  </Button>
                )}
              </Group>
            </>
          ) : (
            <ActivityDetails
              agent={agent}
              event={detail.event}
              missing={detail.missing}
              timestamp={clock(r.timezone).full(detail.event.at) + ' · ' + r.timezone}
              focus={focus}
              navigate={navigate}
            />
          )}
        </Popup>
      )}
    </section>
  )
}
