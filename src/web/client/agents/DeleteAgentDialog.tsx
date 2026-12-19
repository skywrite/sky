import { Button, CheckIcon, Modal, RingProgress } from '@mantine/core'
import { useReducedMotion } from '@mantine/hooks'
import { useEffect, useEffectEvent, useState } from 'react'
import type { AgentSummary } from '#lib/agents/types.ts'
import { AgentPortrait } from './AgentPortrait.tsx'
import { request } from './request.ts'
import './DeleteAgentDialog.css'

const stepMs = 800

interface Props {
  agent: AgentSummary
  busy: boolean
  setBusy: (value: boolean) => void
  onClose: () => void
  onRemoved: (agent: AgentSummary) => void
}

export function DeleteAgentDialog({ agent, busy, setBusy, onClose, onRemoved }: Props) {
  const [error, setError] = useState('')
  const [step, setStep] = useState(-1)
  const [confirmed, setConfirmed] = useState(false)
  const reducedMotion = useReducedMotion()
  const running = agent.status === 'running' || agent.status === 'degraded'
  const steps = [
    { label: running ? 'Shutting down the VM…' : 'Checking the workspace…', value: 30 },
    { label: 'Ending shared access…', value: 60 },
    { label: 'Moving files to Trash…', value: 90 },
  ]
  const done = confirmed && step === steps.length
  const current = done
    ? { label: 'Moved to Trash', value: 100 }
    : (steps[Math.max(0, step)] ?? { label: 'Waiting for Sky to confirm…', value: 95 })
  const finish = useEffectEvent(() => {
    setBusy(false)
    onRemoved(agent)
  })

  // The host does the work in one request. Pace the explanation, but only show success after its reply.
  useEffect(() => {
    if (!busy || step === steps.length) return
    const timer = window.setTimeout(() => setStep(step + 1), step < 0 ? 40 : stepMs)
    return () => window.clearTimeout(timer)
  }, [busy, step, steps.length])
  useEffect(() => {
    if (!done) return
    const timer = window.setTimeout(finish, 600)
    return () => window.clearTimeout(timer)
  }, [done])

  async function remove() {
    setError('')
    setStep(-1)
    setBusy(true)
    try {
      await request('/' + agent.key, {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ registration: agent.registration }),
      })
      setConfirmed(true)
    } catch (error) {
      setBusy(false)
      setError(error instanceof Error ? error.message : 'Could not delete ' + agent.name + '. Try again.')
    }
  }

  return (
    <Modal
      opened
      centered
      onClose={() => !busy && onClose()}
      withCloseButton={!busy}
      closeOnClickOutside={!busy}
      closeOnEscape={!busy}
      title={busy ? (done ? agent.name : 'Deleting ' + agent.name) : 'Delete ' + agent.name + '?'}
      styles={busy ? { header: { justifyContent: 'center' }, title: { textAlign: 'center' } } : undefined}
    >
      {busy ? (
        <div className="sky-agent-removal" data-done={done} data-waiting={!done && step === steps.length}>
          <RingProgress
            role="progressbar"
            aria-label={'Deleting ' + agent.name}
            aria-valuenow={step < 0 ? 0 : current.value}
            aria-valuetext={current.label}
            size={132}
            thickness={5}
            roundCaps
            transitionDuration={reducedMotion ? 0 : done ? 220 : stepMs}
            sections={[{ value: step < 0 ? 0 : current.value, color: done ? 'var(--sky-green)' : 'var(--sky-accent)' }]}
            label={
              done ? (
                <span className="sky-agent-removal-check">
                  <CheckIcon size={36} />
                </span>
              ) : (
                <AgentPortrait agent={{ ...agent, portraitPending: false }} size={92} />
              )
            }
          />
          <div role="status" aria-atomic="true">
            <span key={current.label}>{current.label}</span>
          </div>
        </div>
      ) : (
        <>
          <p>
            {agent.status !== 'stopped' && <>Sky will stop {agent.name} and interrupt any running work. </>}
            Access to shared models and collections will end.
          </p>
          <p>
            The agent’s notebook, chats, files and virtual machine will move to Trash on the Sky host. Your original
            documents will stay in your notebook.
          </p>
          {error && (
            <p role="alert" className="sky-agent-delete-error">
              {error}
            </p>
          )}
          <div className="sky-agent-buttons">
            <Button data-autofocus onClick={onClose}>
              Cancel
            </Button>
            <Button variant="danger" onClick={remove}>
              Move to Trash
            </Button>
          </div>
        </>
      )}
    </Modal>
  )
}
