import { Button, Select, Stack } from '@mantine/core'
import { useState } from 'react'
import type { AgentSummary } from '#lib/agents/types.ts'
import { CodexLogin } from '../CodexLogin.tsx'
import { request } from '../request.ts'

export function HarnessSettings({
  agent,
  notebook,
  connected,
  refresh,
  onSaved,
}: {
  agent: AgentSummary
  notebook?: string
  connected?: boolean
  refresh: () => void
  onSaved: (message: string) => void
}) {
  const current = agent.harness ?? 'pi'
  const [draft, setDraft] = useState<AgentSummary['harness']>()
  const harness = draft ?? current
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  async function save() {
    if (busy || harness === current) return
    setBusy(true)
    setError('')
    try {
      const result = await request<{ pending: boolean }>('/' + agent.key + '/profile', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          action: 'harness',
          harness,
          registration: agent.registration,
          revision: agent.revision ?? 0,
        }),
      })
      onSaved(
        result.pending
          ? 'Saved. Restart the agent to apply the coding harness.'
          : 'Saved. The next terminal mission will use this harness.',
      )
      refresh()
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not save the coding harness. Refresh the agent and retry.')
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="sky-as-block">
      <div className="sky-as-block-head">Coding Harness</div>
      <div className="sky-as-block-pad">
        <Stack gap="sm">
          <Select
            label="Terminal agent in the VM"
            allowDeselect={false}
            value={harness}
            disabled={busy}
            data={[
              { value: 'pi', label: 'Pi' },
              { value: 'codex', label: 'Codex · ChatGPT subscription' },
            ]}
            onChange={(value) => {
              if (value === 'pi' || value === 'codex') setDraft(value)
            }}
          />
          <p className="sky-as-block-note">
            {harness === 'codex' ? (
              <>
                Run <code>codex login</code> on this Mac and sign in with ChatGPT. Enabling Codex lets this VM use that
                subscription, even when shared provider access is off. Login tokens stay on the Mac. Codex downloads on
                first use and defaults to GPT-6.3 Astra (High). Requests count toward the daily limit below.
              </>
            ) : current === 'codex' ? (
              'Switching to Pi disconnects this VM from your Codex subscription immediately.'
            ) : (
              'Pi uses the Agent coding preset and defaults to Reasoning.'
            )}{' '}
            The supervisor and Heartbeat keep their own model settings.
          </p>
          {current === 'codex' && harness === current && notebook && (
            <span className="sky-as-usage-meta" role="status">
              {connected ? 'Codex relay connected' : 'Waiting for the Codex relay'}
            </span>
          )}
          {harness === 'codex' && <CodexLogin />}
          {error && <p role="alert">{error}</p>}
          {harness !== current ? (
            <Button loading={busy} variant="primary" onClick={() => void save()}>
              {harness === 'codex' ? 'Enable Codex subscription' : 'Switch to Pi'}
            </Button>
          ) : notebook ? (
            <Button
              component="a"
              href={notebook + 'settings/ai/models/tasks/' + (current === 'codex' ? 'agent-codex' : 'agent-coding')}
              target="_blank"
              rel="noopener noreferrer"
            >
              Choose coding model ↗
            </Button>
          ) : (
            <span className="sky-as-usage-meta">Start the agent to choose its coding model.</span>
          )}
        </Stack>
      </div>
    </div>
  )
}
