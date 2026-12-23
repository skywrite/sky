import { Button, Modal } from '@mantine/core'
import { useState } from 'react'
import type { AgentAction, AgentSummary } from '#lib/agents/types.ts'

export function DangerSettings({
  agent,
  ready,
  pending,
  busy,
  available,
  control,
  remove,
}: {
  agent: AgentSummary
  ready: boolean
  pending: boolean
  busy: boolean
  available: boolean
  control: (action: AgentAction) => void
  remove: (agent: AgentSummary) => void
}) {
  const [confirmStop, setConfirmStop] = useState(false)

  return (
    <section className="sky-as-pane" aria-label="Danger Zone">
      <div className="sky-as-pane-head">
        <div>
          <h2>Danger Zone</h2>
          <p>Stop {agent.name}’s virtual machine or move its workspace and data to Trash.</p>
        </div>
      </div>

      <div className="sky-as-block">
        <div className="sky-as-block-head">Virtual Machine</div>
        <div className="sky-as-block-pad">
          <div className="sky-as-set-row">
            <div className="sky-as-set-txt">
              <div className="sky-as-set-label">{ready ? `Stop ${agent.name}` : `Start ${agent.name}`}</div>
              <div className="sky-as-set-sub">
                {ready
                  ? 'Interrupts running work. The notebook, data, and VM disk remain safely on this Mac.'
                  : 'Starts the saved VM and reconnects chat, shared models, and the broker.'}
              </div>
            </div>
            <div className="sky-as-set-ctl">
              {!pending && available && (ready || agent.status === 'failed') ? (
                <Button disabled={busy} onClick={() => setConfirmStop(true)}>
                  Stop agent
                </Button>
              ) : null}
              {!pending && available && !ready ? (
                <Button variant="primary" loading={busy} onClick={() => control('start')}>
                  {agent.status === 'failed' && !agent.down ? 'Retry setup' : 'Start agent'}
                </Button>
              ) : null}
            </div>
          </div>
        </div>
      </div>

      <div className="sky-as-danger">
        <h3>Delete Agent</h3>
        <div className="sky-as-set-row" style={{ borderBottom: 0, paddingBottom: 0 }}>
          <div className="sky-as-set-txt">
            <div className="sky-as-set-label">Move {agent.name} to Trash</div>
            <div className="sky-as-set-sub">
              Moves {agent.name}’s notebook, data, and virtual machine to your OS Trash and ends shared collection
              access. Your original notebook documents stay intact.
            </div>
          </div>
          <div className="sky-as-set-ctl">
            <Button variant="danger" disabled={busy || pending} onClick={() => remove(agent)}>
              Delete agent
            </Button>
          </div>
        </div>
      </div>

      <Modal opened={confirmStop} onClose={() => setConfirmStop(false)} centered title={'Stop ' + agent.name + '?'}>
        <p>Running work will be interrupted. The notebook, data, and VM disk will be kept.</p>
        {agent.hasCredentialBindings && (
          <p role="alert">
            {agent.name} has direct SmolVM credentials. Sky can’t restart this VM with network controls until you remove
            those bindings. Check that any programs using them have another way to connect before stopping.
          </p>
        )}
        <div className="sky-agent-buttons">
          <Button onClick={() => setConfirmStop(false)}>Cancel</Button>
          <Button
            variant="primary"
            onClick={() => {
              setConfirmStop(false)
              control('stop')
            }}
          >
            Stop agent
          </Button>
        </div>
      </Modal>
    </section>
  )
}
