import { Button } from '@mantine/core'
import type { ReactNode } from 'react'
import { inPlace } from '../shell/inPlace.ts'

/** The rows' quiet button where it leads to another page. */
export function QuietLink({
  href,
  small,
  navigate,
  children,
}: {
  href: string
  small?: boolean
  navigate: (path: string) => void
  children: ReactNode
}) {
  return (
    <Button
      component="a"
      href={href}
      variant="light"
      color="gray"
      size={small ? 'compact-sm' : 'sm'}
      className="sky-ny-btn"
      onClick={(event) => {
        event.stopPropagation()
        inPlace(event, () => navigate(href))
      }}
    >
      {children}
    </Button>
  )
}
