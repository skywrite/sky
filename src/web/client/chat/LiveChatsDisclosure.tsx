import { useLocalStorage } from '@mantine/hooks'
import { type ReactNode, useId } from 'react'
import './LiveChatsDisclosure.css'

export function LiveChatsDisclosure({
  headingClassName,
  count,
  children,
}: {
  headingClassName: string
  count?: number
  children: ReactNode
}) {
  const listId = useId()
  const [expanded, setExpanded] = useLocalStorage({
    key: 'sky-live-chats-expanded',
    defaultValue: true,
    getInitialValueInEffect: false,
  })

  return (
    <>
      <h2 className={headingClassName}>
        <button
          type="button"
          className="sky-live-chats-toggle"
          aria-expanded={expanded}
          aria-controls={listId}
          onClick={() => setExpanded(!expanded)}
        >
          <span>Live chats</span>
          {count ? (
            <span className="sky-side-chats-count" aria-hidden="true">
              {count}
            </span>
          ) : null}
        </button>
      </h2>
      <div id={listId} hidden={!expanded}>
        {expanded && children}
      </div>
    </>
  )
}
