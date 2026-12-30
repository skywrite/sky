import { inPlace } from '../shell/inPlace.ts'
import { agentAppHref } from './routes.ts'

export function PublishedApps({
  agent,
  apps,
  target,
  navigate,
}: {
  agent: string
  target?: { slug: string; focus?: string }
  apps?: { slug: string; title: string }[]
  navigate?: (to: string) => void
}) {
  return (
    <>
      {apps?.map(({ slug, title }) => {
        const href = agentAppHref(agent, slug, target?.slug === slug ? target.focus : undefined)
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
