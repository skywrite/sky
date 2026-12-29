import { Badge } from '@mantine/core'
import type { SkyAppSummary } from '#lib/views/apps.ts'
import { inPlace } from '../shell/inPlace.ts'
import { appStatus, appTargetHref, formatAppUpdated } from './routes.ts'
import './AppCard.css'

export interface AppCardProps {
  app: SkyAppSummary
  showOwner?: boolean
  navigate: (path: string) => void
}

export function AppCard({ app, showOwner = false, navigate }: AppCardProps) {
  const href = appTargetHref(app)
  const isLive = app.origin === 'agent' || app.source === 'agent'
  return (
    <a className="sky-app-card" href={href} onClick={(event) => inPlace(event, () => navigate(href))}>
      <div className="sky-app-card-top">
        <span className="sky-app-card-badges">
          <Badge variant="light" color={isLive && !app.offline && app.server !== 'offline' ? 'teal' : 'gray'} size="xs">
            {appStatus(app)}
          </Badge>
          {app.liveData && !app.offline && (
            <Badge variant="light" color="green" size="xs">
              Live data
            </Badge>
          )}
        </span>
        {showOwner && <span className="sky-app-card-owner">{app.ownerName ?? 'Sky'}</span>}
      </div>
      <strong className="sky-app-card-title">{app.title}</strong>
      {app.summary && <p className="sky-app-card-summary">{app.summary}</p>}
      <div className="sky-app-card-foot">
        <span>{formatAppUpdated(app.updatedAt)}</span>
        <span className="sky-app-card-open" aria-hidden="true">
          Open →
        </span>
      </div>
    </a>
  )
}
