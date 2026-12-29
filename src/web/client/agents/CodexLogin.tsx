import { Button, Group } from '@mantine/core'
import { useState } from 'react'
import { request } from './request.ts'

export function CodexLogin() {
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  async function check() {
    setBusy(true)
    setMessage('')
    try {
      const { signedIn } = await request<{ signedIn: boolean }>('/codex/login-status', { method: 'POST' })
      setMessage(
        signedIn
          ? 'Codex is signed in with ChatGPT on this Mac.'
          : 'Install or update the Codex CLI on the Mac, run codex login and sign in with ChatGPT.',
      )
    } catch {
      setMessage('Could not check Codex. Check the Mac’s Sky service and retry.')
    } finally {
      setBusy(false)
    }
  }
  return (
    <Group gap="sm">
      <Button size="sm" type="button" variant="default" loading={busy} onClick={() => void check()}>
        Check Codex sign-in
      </Button>
      {message && <span role="status">{message}</span>}
    </Group>
  )
}
