import { Button, Select, Stack } from '@mantine/core'
import { useState } from 'react'
import type { CodexSetup } from '#lib/agents/inference/codexGuest.ts'
import type { AgentSummary } from '#lib/agents/types.ts'
import { CodexLogin } from '../CodexLogin.tsx'
import { request } from '../request.ts'
import { useCodexLogin } from '../useCodexLogin.ts'

const problems = {
  update: 'The VM could not start the Codex check. Update Sky in the VM and reconnect.',
  install:
    'Could not install or start Codex in the VM. Check its disk space and access to registry.npmjs.org, then reconnect.',
  model: 'Choose a compatible OpenAI coding model, then reconnect.',
  relay: 'The VM could not verify its connection to the Mac. Check the Mac’s Sky service and reconnect.',
  'sign-in': 'The Mac needs a new ChatGPT sign-in. Reconnect to continue.',
}

function connectionStatus(agent: AgentSummary, signedIn?: boolean, setup?: CodexSetup) {
  if (signedIn === false || setup?.state === 'sign-in') return problems['sign-in']
  if (agent.status === 'stopped') return 'Codex will connect when you start this agent.'
  if (agent.status === 'failed') return 'Start the agent to finish connecting Codex.'
  if (!setup) return 'Waiting for the VM to connect…'
  if (setup.state === 'preparing') return 'Preparing Codex in the VM and checking the connection…'
  if (setup.state !== 'ready') return problems[setup.state]
  return signedIn ? 'Connected · ' + setup.label : 'Checking the Mac’s sign-in…'
}

export function HarnessSettings({
  agent,
  notebook,
  setup,
  refresh,
  onSaved,
}: {
  agent: AgentSummary
  notebook?: string
  setup?: CodexSetup
  refresh: () => void
  onSaved: (message: string) => void
}) {
  const current = agent.harness ?? 'pi'
  const [draft, setDraft] = useState<AgentSummary['harness']>()
  const harness = draft ?? current
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const codex = useCodexLogin(current === 'codex')
  const { signedIn } = codex

  async function save() {
    if (busy) return
    setBusy(true)
    setError('')
    try {
      if (harness === 'codex' && !(await codex.connect(current === 'codex' && setup?.state === 'sign-in'))) return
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
          ? 'Saved. The coding harness will apply on the next agent start.'
          : harness === 'codex'
            ? 'Mac signed in. Connecting the VM…'
            : 'Switched to Pi. Codex access is off.',
      )
      refresh()
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not save the coding harness. Refresh the agent and retry.')
    } finally {
      setBusy(false)
    }
  }

  const usingCodex = current === 'codex' && harness === 'codex'
  const message = error || (harness === 'codex' && codex.error)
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
              setError('')
              if (value === 'pi' || value === 'codex') setDraft(value)
            }}
          />
          <p className="sky-as-block-note">
            {harness === 'codex' ? (
              <>
                {current !== 'codex' && 'Sky installs Codex and opens ChatGPT on the Mac if you need to sign in. '}
                This VM can use your subscription even when shared provider access is off. Tokens stay on the Mac.
                Requests count toward the daily limit below. If Codex is unavailable, Pi continues with the Agent coding
                model. Provider charges may apply. Work and Activity show the switch.
                {current !== 'codex' && ' The default model is GPT-6.3 Astra (High).'}
              </>
            ) : current === 'codex' ? (
              'Switching to Pi disconnects this VM from your Codex subscription immediately.'
            ) : (
              'Pi uses the Agent coding preset and defaults to Reasoning.'
            )}{' '}
            The supervisor and Heartbeat keep their own model settings.
          </p>
          {usingCodex && (
            <span className="sky-as-usage-meta" role="status">
              {connectionStatus(agent, signedIn, setup)}
            </span>
          )}
          {message && <p role="alert">{message}</p>}
          {harness !== current ? (
            <Button loading={busy} variant="primary" onClick={() => void save()}>
              {harness === 'codex' ? 'Connect Codex' : 'Switch to Pi'}
            </Button>
          ) : (
            <>
              {usingCodex &&
                (signedIn === false ||
                  (agent.status !== 'stopped' && setup?.state !== 'ready' && setup?.state !== 'preparing')) && (
                  <Button loading={busy} onClick={() => void save()}>
                    Reconnect Codex
                  </Button>
                )}
              {notebook ? (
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
            </>
          )}
          <CodexLogin step={codex.step} cancel={codex.cancel} />
        </Stack>
      </div>
    </div>
  )
}
