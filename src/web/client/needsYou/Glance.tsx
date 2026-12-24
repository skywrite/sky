import { Fragment } from 'react'
import { useChanged } from './useChanged.ts'

/** The page's one sentence. It steps into place when it changes, never on arrival. */
export function Glance({ children }: { children: string }) {
  const moved = useChanged(children)
  return (
    <p className="sky-ny-glance" key={children} data-moved={moved || undefined} role="status">
      {/* On a phone a line ends where a sentence does, whenever the sentence fits. */}
      {children.split(/(?<=\.) /).map((sentence, index) => (
        <Fragment key={sentence}>
          {index > 0 && ' '}
          <span>{sentence}</span>
        </Fragment>
      ))}
    </p>
  )
}
