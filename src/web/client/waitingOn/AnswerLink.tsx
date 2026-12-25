import { Button } from '@mantine/core'
import type { MouseEvent } from 'react'
import type { WaitingRow } from '../../../service/handler/waitingOn/types.ts'
import { inPlace } from '../shell/inPlace.ts'
import { savedHref } from './savedHref.ts'

/** Leads to where someone waits for the owner's answer: the messenger itself, or what Sky saved of it. */
export function AnswerLink({
  answer: { via, link, file },
  navigate,
}: {
  answer: NonNullable<WaitingRow['answer']>
  navigate: (path: string) => void
}) {
  if (link)
    return (
      <Button component="a" variant="primary" href={link} target="_blank" rel="noopener noreferrer">
        Answer in {via} ↗
      </Button>
    )
  if (!file) return null
  const href = savedHref(file)
  return (
    <Button
      component="a"
      variant="primary"
      href={href}
      onClick={(event: MouseEvent<HTMLAnchorElement>) => inPlace(event, () => navigate(href))}
    >
      {via === 'Meeting' ? 'Open the meeting' : 'Open the conversation'}
    </Button>
  )
}
