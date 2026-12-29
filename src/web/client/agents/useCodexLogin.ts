import { useEffect, useRef, useState } from 'react'
import type { LoginProgress } from '#lib/agents/inference/codexLogin.ts'
import { request } from './request.ts'

class ConnectionError extends Error {}

async function authorize(signal: AbortSignal, progress: (stage: LoginProgress) => void, reauthorize: boolean) {
  const response = await fetch('/agents/_api/codex/connect', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ reauthorize }),
    cache: 'no-store',
    signal,
  })
  if (!response.ok) {
    const error = await response.json().catch(() => null)
    throw new ConnectionError(error?.message || 'Could not connect Codex. Check the Mac’s Sky service and retry.')
  }
  if (!response.body || !response.headers.get('content-type')?.startsWith('application/x-ndjson')) return false
  let buffer = ''
  let ready = false
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader()
  for (;;) {
    const part = await reader.read()
    if (part.done) break
    buffer += part.value
    const lines = buffer.split('\n')
    buffer = lines.pop()!
    for (const line of lines) {
      const { step, message } = JSON.parse(line)
      if (ready) return false
      if (step === 'failed') throw new ConnectionError(message)
      if (step === 'ready') ready = true
      else if (['checking', 'installing', 'authorizing', 'verifying'].includes(step)) progress(step)
      else return false
    }
  }
  return ready && buffer === ''
}

export function useCodexLogin(monitor = false) {
  const current = useRef<AbortController | null>(null)
  const [step, setStep] = useState<LoginProgress>()
  const [error, setError] = useState('')
  useEffect(() => () => current.current?.abort(), [])
  const [signedIn, setSignedIn] = useState<boolean>()
  useEffect(() => {
    if (!monitor || step) return
    let controller: AbortController | undefined
    const check = async () => {
      controller?.abort()
      controller = new AbortController()
      const { signal } = controller
      try {
        const status = await request<{ signedIn: boolean }>('/codex/login-status', { method: 'POST', signal })
        if (!signal.aborted) setSignedIn(status.signedIn)
      } catch {
        if (!signal.aborted) setSignedIn(false)
      }
    }
    void check()
    window.addEventListener('focus', check)
    return () => {
      controller?.abort()
      window.removeEventListener('focus', check)
    }
  }, [monitor, step])
  async function connect(reauthorize = false) {
    if (current.current) return false
    const controller = new AbortController()
    current.current = controller
    setStep('checking')
    setError('')
    try {
      const confirmed = await authorize(controller.signal, setStep, reauthorize)
      if (!confirmed) throw new ConnectionError('The Codex connection was interrupted. Retry from the owner’s Sky.')
      if (controller.signal.aborted) return false
      setSignedIn(true)
      return true
    } catch (cause) {
      if (!controller.signal.aborted)
        setError(
          cause instanceof ConnectionError
            ? cause.message
            : 'Could not reach Codex. Check the Mac’s Sky service and retry.',
        )
      return false
    } finally {
      current.current = null
      controller.abort()
      setStep(undefined)
    }
  }
  return { step, error, signedIn, connect, cancel: () => current.current?.abort() }
}
