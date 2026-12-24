import { Button } from '@mantine/core'
import type { AboutBuild, BuildCheck } from '../../../service/handler/settings/build.ts'
import { inPlace } from '../shell/inPlace.ts'
import { AboutTime } from './AboutTime.tsx'
import { AutomaticUpdates } from './AutomaticUpdates.tsx'
import { mono, plural, Row } from './settingsBlocks.tsx'
import { SETTINGS_PAGES } from './settingsRoutes.ts'
import { useAbout } from './useAbout.ts'

function distance({ behind, ahead }: NonNullable<BuildCheck['counts']>, cached: boolean) {
  const target = cached ? 'the last fetched origin/main' : 'origin/main'
  if (behind) return `${plural(behind, 'commit')} behind ${target}${ahead ? ` · ${plural(ahead, 'commit')} ahead` : ''}`
  if (ahead) return `${plural(ahead, 'commit')} ahead of ${target}`
  return cached ? 'Matches the last fetched origin/main' : 'Up to date with origin/main'
}

function commit({ version, date, committedAt }: AboutBuild) {
  return (
    <>
      {committedAt !== undefined ? <AboutTime at={committedAt} format="commit" /> : date}
      {date && ' · '}
      {version && mono(version)}
    </>
  )
}

function comparison(result?: BuildCheck) {
  if (!result) return { label: 'Checking origin/main…' }
  const { head, origin, counts, cached } = result
  if (!head) return { label: 'No Git commit found', sub: 'Check that Sky is installed from a Git checkout.' }
  if (!origin)
    return {
      label: 'Couldn’t read origin/main',
      sub: 'Check your connection and that the origin remote has a main branch.',
    }
  if (!counts)
    return {
      label: 'Couldn’t compare commit histories',
      sub: (
        <>
          {commit(origin)}
          <span className="sky-set-line">Check that this checkout has the full history of both branches.</span>
        </>
      ),
    }
  return {
    label: distance(counts, cached),
    sub: (
      <>
        {commit(origin)}
        {cached && (
          <span className="sky-set-line">Sky couldn’t refresh origin/main. Check your connection and try again.</span>
        )}
      </>
    ),
  }
}

const serviceLabels = {
  connecting: 'Connecting…',
  running: 'Running',
  restarting: 'Restarting…',
  offline: 'Out of reach',
  unavailable: 'Status unavailable',
}

type Props = {
  about?: AboutBuild
  /** Only an agent's own Sky lists what its updates brought. */
  agent: boolean
  navigate: (to: string) => void
}

export function AboutPane({ about, agent, navigate }: Props) {
  const { service, build, checking, failed, checkAgain, updates } = useAbout()
  const head = build ? build.head : about
  const disconnected = service === 'restarting' || service === 'offline'
  const changed = updates.settings?.buildHead && head?.version && !updates.settings.buildHead.startsWith(head.version)
  const { label, sub } = disconnected
    ? { label: 'Waiting to reconnect', sub: build?.origin && commit(build.origin) }
    : failed
      ? { label: 'Check unavailable', sub: 'Sky couldn’t check for updates. Try again.' }
      : comparison(checking ? undefined : build)
  return (
    <>
      <div className="sky-block">
        <div className="sky-about-banner">
          <div className="sky-about-brand">
            <span className="sky-about-mark" aria-hidden="true">
              sky
            </span>
            <div>
              <strong>Sky</strong>
              <span>Personal notebook and local sync service</span>
            </div>
          </div>
          <Button size="sm" component="a" href="https://github.com/skywrite/sky/blob/main/docs/public/upgrade.md">
            How to update
          </Button>
        </div>
        <div className="sky-block-pad">
          <Row
            label={disconnected || failed || (checking && changed) ? 'Last known HEAD' : 'Current HEAD'}
            sub={
              head?.version
                ? commit(head)
                : checking || service === 'connecting'
                  ? 'Reading commit…'
                  : 'Commit unavailable'
            }
          />
          <Row
            label={<span role="status">{label}</span>}
            sub={
              <>
                {sub}
                {build && (
                  <span className="sky-set-line">
                    {build.cached ? 'Last attempt' : 'Last checked'} <AboutTime at={build.checkedAt} />
                  </span>
                )}
              </>
            }
          >
            <Button size="sm" loading={checking} disabled={!checkAgain} onClick={checkAgain}>
              Check again
            </Button>
          </Row>
          {agent && (
            <Row label="Updates" sub="What each update brought.">
              <Button
                size="sm"
                component="a"
                href={SETTINGS_PAGES.updates.href}
                onClick={(event) => inPlace(event, () => navigate(SETTINGS_PAGES.updates.href))}
              >
                See updates
              </Button>
            </Row>
          )}
          <Row
            label="Service"
            sub={
              disconnected
                ? 'Sky will reconnect automatically. Showing the last known update status.'
                : service === 'unavailable'
                  ? 'Sky couldn’t read update activity. Retrying automatically.'
                  : 'Update activity refreshes every 5 seconds.'
            }
            last
          >
            <span role="status" className={service === 'running' ? 'sky-set-status' : 'sky-set-off'}>
              {serviceLabels[service]}
            </span>
          </Row>
        </div>
      </div>
      <AutomaticUpdates {...updates} />
    </>
  )
}
