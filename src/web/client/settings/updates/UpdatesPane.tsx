import type { MouseEvent, ReactNode } from 'react'
import type { FinishedUpdate } from '../../../../lib/upgrade/updateLog.ts'
import { taskHref } from '../models/routes.ts'
import { plural } from '../settingsBlocks.tsx'
import { SETTINGS_PAGES } from '../settingsRoutes.ts'
import { dayName, migrationLines, undescribed, updateDays } from './updateDays.ts'
import { useUpdateLog } from './useUpdateLog.ts'
import './UpdatesPane.css'

/** What each update brought this agent. Each day is named once; its updates follow, newest first. */
export function UpdatesPane({ navigate }: { navigate: (to: string) => void }) {
  const { log, error } = useUpdateLog()
  const link = (href: string, label: string) => (
    <a
      href={href}
      onClick={(event: MouseEvent<HTMLAnchorElement>) => {
        if (event.button || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
        event.preventDefault()
        navigate(href)
      }}
    >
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
      <p className="sky-updates-note">
        No updates yet. After the next one, what’s new shows here. Automatic updates are in{' '}
        {link(SETTINGS_PAGES.about.href, SETTINGS_PAGES.about.label)}.
      </p>
    )
  }
  const unread = log.updates.some((update) => update.failures && undescribed(update))
  return (
    <div className="sky-updates">
      {unread && (
        <p className="sky-updates-note" role="status">
          The model that describes updates didn’t answer, so some have no description yet. Sky tries again within the
          hour. {link(taskHref('agent-updates'), 'Check the model')}
        </p>
      )}
      <table>
        <colgroup>
          <col className="sky-updates-col-day" />
          <col className="sky-updates-col-time" />
          <col />
          <col className="sky-updates-col-migration" />
          <col className="sky-updates-col-diff" />
        </colgroup>
        <thead>
          <tr>
            <td colSpan={2} />
            <th scope="col">What’s new</th>
            <th scope="col">Migration</th>
            <th scope="col">Diff</th>
          </tr>
        </thead>
        {updateDays(log.updates).map(({ ymd, updates }) => (
          <tbody key={ymd}>
            {updates.map((update, index) => (
              <tr key={update.id}>
                {index === 0 && (
                  <th scope="rowgroup" rowSpan={updates.length}>
                    {dayName(ymd)}
                  </th>
                )}
                <td className="sky-updates-time">{update.time}</td>
                <td className="sky-updates-new">{whatsNew(update)}</td>
                <td className="sky-updates-migration">{migration(update)}</td>
                <td className="sky-updates-diff">{diff(update)}</td>
              </tr>
            ))}
          </tbody>
        ))}
      </table>
    </div>
  )
}

const quiet = (text: string) => <span className="sky-updates-quiet">{text}</span>

function lines(of: string[], rest: string[] = []): ReactNode {
  return (
    <ul>
      {of.map((line) => (
        <li key={line}>{line}</li>
      ))}
      {rest.map((line) => (
        <li key={line} className="sky-updates-quiet">
          {line}
        </li>
      ))}
    </ul>
  )
}

function whatsNew({ files, news, failures, undone }: FinishedUpdate): ReactNode {
  if (undone) return quiet('Rolled back')
  if (!files) return quiet('Notebook check')
  if (news?.length) return lines(news)
  return quiet(failures ? 'No description yet' : 'Reading the changes…')
}

function migration({ migration }: FinishedUpdate): ReactNode {
  if (migration === 'off') return quiet('Notebook changes are off')
  if (!migration) return quiet('Details are no longer saved')
  const { lines: changes, rest } = migrationLines(migration)
  return changes.length || rest.length ? lines(changes, rest) : quiet('Nothing to change')
}

function diff({ from, to, files }: FinishedUpdate): ReactNode {
  if (!files) return null
  return (
    <a
      href={`https://github.com/skywrite/sky/compare/${from}...${to}`}
      target="_blank"
      rel="noreferrer"
      title={`${from.slice(0, 7)} → ${to.slice(0, 7)}, see it on GitHub`}
    >
      {plural(files, 'file')}
    </a>
  )
}
