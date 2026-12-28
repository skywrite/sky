import { useEffect, useState } from 'react'
import { AppDetail } from './AppDetail.tsx'
import './AppsMain.css'

export interface SlidesMainProps {
  slug: string
  navigate: (path: string, replace?: boolean) => void
}

/**
 * Dedicated view for a Sky Slides deck (`/slides/<slug>`), owned by Sky Made rather than the Apps shelf.
 */
export function SlidesMain({ slug, navigate }: SlidesMainProps) {
  const [title, setTitle] = useState<string | null>(null)

  useEffect(() => {
    document.title = title ? `sky · ${title} · Slides` : 'sky · Slides'
  }, [title])

  return (
    <main className="sky-main">
      <div className="sky-scroll sky-apps">
        <div className="sky-apps-inner">
          <AppDetail
            slug={slug}
            mode="slides"
            backHref="/made"
            backLabel="Sky Made"
            navigate={navigate}
            onTitleChange={setTitle}
          />
        </div>
      </div>
    </main>
  )
}
