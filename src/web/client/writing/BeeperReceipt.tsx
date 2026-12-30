import { UnstyledButton } from '@mantine/core'
import { useState, type ReactNode } from 'react'

export function BeeperReceipt({
  chat,
  className,
  children,
}: {
  chat: string
  className?: string
  children: ReactNode
}) {
  const [error, setError] = useState('')
  const open = async () => {
    setError('')
    try {
      const response = await fetch(`/settings/_api/connections/beeper/chats/${encodeURIComponent(chat)}/open`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{}',
      })
      if (!response.ok) throw new Error()
    } catch {
      setError('Open Beeper Desktop and try again.')
    }
  }
  return (
    <>
      <UnstyledButton className={className ?? 'sky-beeper-receipt'} onClick={() => void open()}>
        {children} ↗
      </UnstyledButton>
      {error && <span role="alert"> {error}</span>}
    </>
  )
}
