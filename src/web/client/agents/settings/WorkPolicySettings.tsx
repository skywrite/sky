import { Button, Checkbox, Stack } from '@mantine/core'
import { useState } from 'react'
import { legacyPolicy, policySummary, type AgentSummary } from '#lib/agents/types.ts'
import type { WorkPolicy } from '#lib/agents/workPolicy.ts'
import { request } from '../request.ts'

function settingsSummary(policy: WorkPolicy) {
  const heartbeat = !policy.initiative
    ? 'On request'
    : policy.monitorFolders
      ? 'Heartbeat with linked folders'
      : 'Heartbeat'
  return [policySummary(policy), heartbeat].join(' · ')
}

export function WorkPolicySettings({
  agent,
  refresh,
  onSaved,
}: {
  agent: AgentSummary
  refresh: () => void
  onSaved: (message: string) => void
}) {
  const initial = agent.workPolicy ?? legacyPolicy(agent.responsibilities)
  const [draft, setDraft] = useState<WorkPolicy>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  async function save() {
    if (!draft || busy) return
    setBusy(true)
    setError('')
    try {
      const result = await request<{ pending: boolean }>('/' + agent.key + '/profile', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          action: 'workPolicy',
          registration: agent.registration,
          revision: agent.revision ?? 0,
          workPolicy: draft,
        }),
      })
      setDraft(undefined)
      onSaved(
        result.pending
          ? 'Saved. Start the agent to update its notebook.'
          : 'Saved. Existing assignments keep their settings until changed in Work.',
      )
      refresh()
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not save. Refresh the agent and retry.')
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="sky-as-block">
      <div className="sky-as-block-head">Autonomy &amp; Review</div>
      <div className="sky-as-block-pad">
        <Stack gap="sm">
          <p>
            {agent.workPolicy ? 'New assignments' : 'Starting brief estimate · Legacy profile'} —{' '}
            {settingsSummary(initial)}
          </p>
          {!draft ? (
            <Button variant="default" onClick={() => setDraft(initial)}>
              Review settings
            </Button>
          ) : (
            <>
              <Checkbox
                label="Carry out assignments with granted tools"
                checked={draft.autonomous}
                disabled={busy}
                onChange={(e) =>
                  setDraft({
                    ...draft,
                    autonomous: e.currentTarget.checked,
                    ...(!e.currentTarget.checked && { autoComplete: false, automaticCheckout: false }),
                  })
                }
              />
              <Checkbox
                label="Let Heartbeat start work within this role"
                checked={draft.initiative}
                disabled={busy}
                onChange={(e) =>
                  setDraft({
                    ...draft,
                    initiative: e.currentTarget.checked,
                    monitorFolders: e.currentTarget.checked && draft.monitorFolders,
                  })
                }
              />
              <Checkbox
                label="Watch readable linked folders that include future files"
                checked={draft.monitorFolders}
                disabled={busy || !draft.initiative}
                onChange={(e) => setDraft({ ...draft, monitorFolders: e.currentTarget.checked })}
              />
              <Checkbox
                label="Approve the approach before work starts"
                checked={draft.checkFirst}
                disabled={busy}
                onChange={(e) => setDraft({ ...draft, checkFirst: e.currentTarget.checked })}
              />
              <Checkbox
                label="Finish verified work without final review"
                checked={draft.autoComplete}
                disabled={busy || !draft.autonomous}
                onChange={(e) => setDraft({ ...draft, autoComplete: e.currentTarget.checked })}
              />
              <Checkbox
                label="Allow automatic checkout within Money rules"
                checked={draft.automaticCheckout}
                disabled={busy || !draft.autonomous}
                onChange={(e) => setDraft({ ...draft, automaticCheckout: e.currentTarget.checked })}
              />
              <p>After saving — {settingsSummary(draft)}</p>
              <p>
                Heartbeat and the checkout limit apply across the agent. Existing assignments keep their plan until you
                apply these settings in Work. Resource grants stay unchanged.
              </p>
              {error && <div role="alert">{error}</div>}
              <div className="sky-agent-buttons">
                <Button disabled={busy} onClick={() => void save()}>
                  Save these settings
                </Button>
                <Button disabled={busy} variant="default" onClick={() => setDraft(undefined)}>
                  Cancel
                </Button>
              </div>
            </>
          )}
        </Stack>
      </div>
    </div>
  )
}
