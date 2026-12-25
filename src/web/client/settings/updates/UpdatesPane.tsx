import type { ReactNode } from 'react'
import { epochMillisecondsNow } from '#universal/dates/nbdt/mod.ts'
import type { FinishedUpdate } from '../../../../lib/upgrade/updateLog.ts'
import type { UpdateLogStatus } from '../../../../service/handler/settings/updates.ts'
import { inPlace } from '../../shell/inPlace.ts'
import { taskHref } from '../models/routes.ts'
import { plural, sinceLabel } from '../settingsBlocks.tsx'
import { SETTINGS_PAGES } from '../settingsRoutes.ts'
import { dayName, daySubtitle, hasSummary, migrationDetails, undescribed, updateDays } from './updateDays.ts'
import { useUpdateLog } from './useUpdateLog.ts'
import './UpdatesPane.css'

/** What each update brought this agent. Grouped into Day Cards with right-side migration accents, newest first. */
export function UpdatesPane({ navigate }: { navigate: (to: string) => void }) {
  const { log, error } = useUpdateLog()
  const link = (href: string, label: ReactNode, className?: string) => (
    <a href={href} className={className} onClick={(event) => inPlace(event, () => navigate(href))}>
      {label}
    </a>
  )
  if (!log) {
    return (
      <p className="sky-updates-note" role="status">
        {error ? `Updates couldn’t be loaded. ${error} Trying again…` : 'Loading updates…'}
      </p>
    )
  }
  if (!log.updates.length) {
    return (
      <div className="sky-updates">
        {log.status && <StatusStrip status={log.status} navigate={navigate} />}
        <p className="sky-updates-note">
          No updates yet. After the next one, what’s new shows here. Automatic Updates are in{' '}
          {link(SETTINGS_PAGES.about.href, SETTINGS_PAGES.about.label)}.
        </p>
      </div>
    )
  }
  const unread = log.updates.some((update) => update.failures && undescribed(update))
  const days = updateDays(log.updates)
  return (
    <div className="sky-updates">
      <StatusStrip status={log.status} latest={log.updates[0]} navigate={navigate} />
      {unread && (
        <div className="sky-updates-alert" role="status">
          <div>
            <strong>Some updates have no description yet.</strong> The model that describes updates didn’t answer. Sky
            tries again within the hour.
          </div>
          {link(taskHref('agent-updates'), 'Check the model →')}
        </div>
      )}
      <div className="sky-updates-cards">
        {days.map(({ ymd, updates }, dayIndex) => {
          const title = dayName(ymd)
          const date = daySubtitle(ymd)
          const headingId = `sky-updates-day-${ymd}`
          return (
            <section key={ymd} className="sky-updates-day" aria-labelledby={headingId}>
              <div className="sky-updates-day-head">
                <h2 id={headingId}>{title}</h2>
                {date && <span className="sky-updates-date">{date}</span>}
                <span className="sky-updates-count">{plural(updates.length, 'update')}</span>
              </div>
              <div className="sky-updates-card">
                {dayIndex === 0 && (
                  <div className="sky-updates-cols" aria-hidden="true">
                    <span>Time</span>
                    <span>What’s new</span>
                    <span>Migration</span>
                    <span>Diff</span>
                  </div>
                )}
                {updates.map((update) => {
                  const checkOnly = !update.files && !update.undone
                  return (
                    <div key={update.id} className="sky-updates-row" data-kind={checkOnly ? 'check' : undefined}>
                      <div className="sky-updates-time">{update.time}</div>
                      <div className="sky-updates-body">{whatsNew(update)}</div>
                      <div className="sky-updates-mig">{migration(update)}</div>
                      {diff(update)}
                    </div>
                  )
                })}
              </div>
            </section>
          )
        })}
      </div>
    </div>
  )
}

function StatusStrip({
  status,
  latest,
  navigate,
}: {
  status?: UpdateLogStatus
  latest?: FinishedUpdate
  navigate: (to: string) => void
}) {
  const automatic = status ? status.policy.mode !== 'off' : undefined
  const migrate = status ? status.policy.migrate : undefined
  const head = (status?.buildHead ?? latest?.to)?.slice(0, 7)
  const latestSince = latest ? lowercaseFirst(sinceLabel(latest.at, epochMillisecondsNow())) : null
  const policyText =
    automatic === undefined
      ? null
      : !automatic
        ? 'Automatic updates off'
        : migrate
          ? 'Auto-updates & migrations on'
          : 'Auto-updates on'
  const stateLabel = automatic === false ? 'Automatic updates off' : 'Up to date'
  const showPolicyDetail = automatic === true && policyText
  return (
    <div className="sky-updates-summary">
      <div className="sky-updates-summary-left">
        <span className="sky-updates-summary-state">
          <span className="sky-updates-dot" data-tone={automatic === false ? 'muted' : undefined} aria-hidden="true" />
          {stateLabel}
        </span>
        {latestSince && <span className="sky-updates-summary-item">Updated {latestSince}</span>}
        {head && <span className="sky-updates-summary-item sky-updates-mono">{head}</span>}
        {showPolicyDetail && <span className="sky-updates-summary-item">{policyText}</span>}
      </div>
      <a
        className="sky-updates-manage"
        href={SETTINGS_PAGES.about.href}
        onClick={(event) => inPlace(event, () => navigate(SETTINGS_PAGES.about.href))}
      >
        Manage in About Sky →
      </a>
    </div>
  )
}

function lowercaseFirst(text: string): string {
  return text ? text.charAt(0).toLowerCase() + text.slice(1) : text
}

function whatsNew({ files, summary, news, failures, undone }: FinishedUpdate): ReactNode {
  if (undone) {
    return (
      <span className="sky-updates-pill" data-tone="warn">
        <span className="sky-updates-dot" data-tone="warn" aria-hidden="true" />
        Rolled back
      </span>
    )
  }
  if (!files) {
    return (
      <span className="sky-updates-check">
        <CheckCircleIcon />
        <span>Notebook checked — nothing to change</span>
      </span>
    )
  }
  if (hasSummary(summary)) {
    const { abilities, improved } = summary
    if (!abilities.length && improved) {
      return (
        <p className="sky-updates-improved">
          <span className="sky-updates-improved-label">Improved:</span> {improved}
        </p>
      )
    }
    return (
      <>
        <ul className="sky-updates-list">
          {abilities.map(({ title, detail }) => (
            <li key={`${title}\0${detail}`} data-kind="ability">
              <span className="sky-updates-item-title">{title}</span>
              <span className="sky-updates-item-dash" aria-hidden="true">
                —
              </span>
              <span className="sky-updates-item-detail">{detail}</span>
            </li>
          ))}
        </ul>
        {improved && (
          <p className="sky-updates-also">
            <span className="sky-updates-improved-label">Also improved:</span> {improved}
          </p>
        )}
      </>
    )
  }
  if (news?.length) {
    return (
      <ul className="sky-updates-list">
        {news.map((line) => (
          <li key={line}>{line}</li>
        ))}
      </ul>
    )
  }
  return failures ? (
    <span className="sky-updates-pill">
      <span className="sky-updates-dot" data-tone="muted" aria-hidden="true" />
      No description yet
    </span>
  ) : (
    <span className="sky-updates-pill" data-tone="live">
      <span className="sky-updates-dot" data-tone="live" aria-hidden="true" />
      Reading the changes…
    </span>
  )
}

function migration(update: FinishedUpdate): ReactNode {
  if (update.undone || undescribed(update)) return null
  const value = update.migration
  if (value === 'off') {
    return (
      <div className="sky-updates-mig-quiet" data-state="off">
        Notebook changes off
      </div>
    )
  }
  if (!value) {
    return <div className="sky-updates-mig-quiet">Details are no longer saved</div>
  }
  const { changes, more, notes, inspector } = migrationDetails(value)
  const inspectorLabel =
    inspector === 'pi'
      ? 'Pi inspected the code'
      : inspector === 'codex'
        ? 'Codex inspected the code'
        : inspector === 'claude'
          ? 'Claude inspected the code'
          : null
  if (!changes.length && !notes) {
    return inspectorLabel ? <div className="sky-updates-mig-quiet">{inspectorLabel}</div> : null
  }
  return (
    <div className="sky-updates-mig-active">
      <div className="sky-updates-mig-head">
        <MigrationIcon />
        <span>Migrated</span>
        {notes > 0 && <span className="sky-updates-mig-notes">· {plural(notes, 'note')}</span>}
      </div>
      {(changes.length > 0 || more > 0 || inspectorLabel) && (
        <ul className="sky-updates-mig-list">
          {changes.map(({ kind, from, to }) => (
            <li key={`${kind}\0${from}\0${to}`}>
              <span className="sky-updates-mig-token">{from}</span>
              <span className="sky-updates-mig-arrow" aria-hidden="true">
                →
              </span>
              <span className="sky-updates-mig-token">{to}</span>
            </li>
          ))}
          {more > 0 && <li className="sky-updates-mig-more">{more} more</li>}
          {inspectorLabel && <li className="sky-updates-mig-more">{inspectorLabel}</li>}
        </ul>
      )}
    </div>
  )
}

function diff({ from, to, files }: FinishedUpdate): ReactNode {
  if (!files) return <span />
  return (
    <a
      className="sky-updates-diff"
      href={`https://github.com/skywrite/sky/compare/${from}...${to}`}
      target="_blank"
      rel="noreferrer"
      title={`${from.slice(0, 7)} → ${to.slice(0, 7)}, see it on GitHub`}
    >
      {plural(files, 'file')}
      <ArrowUpRightIcon />
    </a>
  )
}

function ArrowUpRightIcon() {
  return (
    <svg viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path
        d="M5 11 11 5M6.5 5H11v4.5"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  )
}

function CheckCircleIcon() {
  return (
    <svg viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <circle cx="8" cy="8" r="6" stroke="currentColor" strokeWidth="1.4" />
      <path
        d="m5.5 8.1 1.7 1.7 3.3-3.5"
        stroke="currentColor"
        strokeWidth="1.4"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  )
}

function MigrationIcon() {
  return (
    <svg viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path
        d="M3 4.5h10M3 8h6.5M3 11.5h4.5M11.5 9.5 13.5 11.5 11.5 13.5"
        stroke="currentColor"
        strokeWidth="1.4"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  )
}
