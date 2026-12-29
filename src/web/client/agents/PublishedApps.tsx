import { inPlace } from '../shell/inPlace.ts'
import { agentAppHref } from './routes.ts'

export function PublishedApps({
  agent,
  apps,
  navigate,
}: {
  agent: string
  apps?: { slug: string; title: string }[]
  navigate?: (to: string) => void
}) {
  return (
    <>
      {apps?.map(({ slug, title }) => {
        const href = agentAppHref(agent, slug)
        return (
          <a
            key={slug}
            className="sky-agent-app-link"
            href={href}
            onClick={(event) => {
              if (navigate) inPlace(event, () => navigate(href))
            }}
          >
            <span>Open App · {title}</span>
            <span aria-hidden="true">→</span>
          </a>
        )
      })}
    </>
  )
}
