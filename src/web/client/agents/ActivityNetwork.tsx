import { Button, Group, Select } from '@mantine/core'
import type { ActivityPage, ActivityQuery, Category } from '#lib/agents/broker/activity.ts'
import { ActivityIcon } from './ActivityIcon.tsx'
import { clock, periods, type Focus } from './activityPresentation.ts'

type Props = {
  report: ActivityPage
  focus: Focus
  period: ActivityQuery['period']
  filter: ActivityQuery['network']
  offset: number
  change: (filter: ActivityQuery['network'], offset: number) => void
  loading: boolean
}

export function ActivityNetwork({ report: r, focus, filter, period, offset, change, loading }: Props) {
  const { day, time, full } = clock(r.timezone)
  const filters: [ActivityQuery['network'], string, number][] = [
    ['all', 'All destinations', r.destinationCount],
    ['repeated', '3 or more denials', r.repeated],
    ['addresses', 'New destinations', r.unfamiliar],
    ['hints', 'New host hints', r.newNames],
    ['processes', 'New process pairs', r.changedPairs],
  ]
  const stats: [Category, string][] = [
    ['allowed', 'TCP allowed'],
    ['denied', 'TCP blocked'],
    ['sockets', 'Socket samples'],
  ]
  return (
    <>
      <p className="sky-activity-stamp">
        {periods[period]} · {r.timezone}
      </p>
      <div className="sky-activity-totals">
        {stats.map(([category, label]) => (
          <button key={category} onClick={() => focus(label, { category })}>
            <strong>{r.counts[category].toLocaleString()}</strong>
            {label}
          </button>
        ))}
      </div>
      {!r.network && <p>Mac network controls are off. Linux can still report open sockets.</p>}
      {r.destinationCount > 0 && (
        <Select
          aria-label="Filter destinations"
          allowDeselect={false}
          value={filter}
          data={filters
            .filter(([value, , count]) => value === 'all' || value === filter || count > 0)
            .map(([value, label, count]) => ({ value, label: label + ' · ' + count.toLocaleString() }))}
          onChange={(v) => change(v as ActivityQuery['network'], 0)}
        />
      )}
      <div aria-busy={loading}>
        {!r.destinations.length && (
          <p>
            {r.destinationCount
              ? 'No matching destinations. Choose All destinations to see every address.'
              : 'No destinations were recorded in this period.'}
          </p>
        )}
        {r.destinations.map((d) => {
          const last = day(d.first) === day(d.last) ? time(d.last) : full(d.last)
          return (
            <button
              className="sky-activity-destination"
              key={d.address}
              disabled={loading}
              onClick={() => focus(d.address, { endpoint: d.address })}
            >
              <span>
                <strong>{d.address}</strong>
                {d.newAddress && <em>New</em>}
                {d.hints.length > 0 && (
                  <small>
                    Host hint · {d.hints.map((h) => h + (d.newHints.includes(h) ? ' (new)' : '')).join(', ')}
                  </small>
                )}
                {d.processes.length > 0 && (
                  <small>
                    Linux · {d.processes.map((p) => p + (d.newProcesses.includes(p) ? ' (new here)' : '')).join(', ')}
                  </small>
                )}
                <small>
                  {period === 'today' ? '' : day(d.first) + ' · '}
                  {time(d.first)}
                  {d.last !== d.first && time(d.first) !== last ? ' – ' + last : ''}
                </small>
              </span>
              <span>
                {!!d.denied && <strong className="sky-activity-blocked">{d.denied} blocked</strong>}
                {!!d.allowed && <small>{d.allowed} allowed</small>}
                {!!d.sockets && <small>{d.sockets} sampled</small>}
              </span>
              <ActivityIcon name="right" size={15} />
            </button>
          )
        })}
      </div>
      {r.selectedCount > r.groupSize && (
        <Group justify="space-between">
          <Button disabled={loading || !offset} onClick={() => change(filter, Math.max(0, r.offset - r.groupSize))}>
            Previous
          </Button>
          <span>
            {r.offset + 1}–{r.offset + r.destinations.length} of {r.selectedCount}
          </span>
          <Button
            disabled={loading || r.offset + r.groupSize >= r.selectedCount}
            onClick={() => change(filter, r.offset + r.groupSize)}
          >
            Next
          </Button>
        </Group>
      )}
      {r.counts.ungrouped > 0 && (
        <Button onClick={() => focus('Ungrouped records', { category: 'ungrouped' })}>
          Ungrouped records · {r.counts.ungrouped}
        </Button>
      )}
      <details>
        <summary>How to read these records</summary>
        <p>
          Each destination groups a protocol, IP address and port. A Mac decision and a sampled Linux socket can refer
          to the same connection. Neither confirms what happened on a site.
        </p>
        <p>
          Host names are unverified hints.{' '}
          {r.comparison
            ? 'New labels compare observations with the preceding seven days.'
            : r.baselinePartial
              ? 'The scan limit cut the comparison short.'
              : 'No comparable seven-day history is available for this period.'}
        </p>
      </details>
    </>
  )
}
