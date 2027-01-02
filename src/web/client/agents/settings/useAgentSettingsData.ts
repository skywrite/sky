import { useCallback, useEffect, useRef, useState } from 'react'
import type { OwnerCommand, Report as BrokerReport } from '#lib/agents/broker/protocol.ts'
import type { InferenceSettings } from '#lib/agents/inference/manager.ts'
import type { RepositoryAction, RepositoryReport } from '#lib/agents/repositories.ts'
import type { MachineSample } from '#lib/agents/resources.ts'
import type { SoftwareCommand, SoftwareReport } from '#lib/agents/software/policy.ts'
import type { AgentSummary } from '#lib/agents/types.ts'
import type { Overview } from '../../../../service/handler/collections/types.ts'
import { errorText, getAccess, request as collectionRequest } from '../../collections/api.ts'
import { request } from '../request.ts'

export type WithoutRegistration<T> = T extends unknown ? Omit<T, 'registration'> : never
export type BrokerSend = (command: WithoutRegistration<OwnerCommand>) => Promise<boolean>

interface PollOptions<T> {
  enabled: boolean
  paused?: boolean
  intervalMs: (data: T | undefined) => number
}

function useVisibilityPoll<T>(
  fetcher: (signal: AbortSignal, returning: boolean) => Promise<T>,
  { enabled, paused = false, intervalMs }: PollOptions<T>,
  deps: readonly unknown[],
) {
  const [data, setData] = useState<T>()
  const [error, setError] = useState('')
  const [revision, setRevision] = useState(0)
  const intervalRef = useRef(intervalMs)
  intervalRef.current = intervalMs
  const fetcherRef = useRef(fetcher)
  fetcherRef.current = fetcher

  const reload = useCallback(() => setRevision((value) => value + 1), [])

  useEffect(() => {
    if (!enabled || paused) return
    const controller = new AbortController()
    let timer: number | undefined

    const schedule = (latest: T | undefined) => {
      if (controller.signal.aborted || document.hidden) return
      window.clearTimeout(timer)
      timer = window.setTimeout(() => void run(), intervalRef.current(latest))
    }

    async function run(returning = false) {
      let latest: T | undefined
      try {
        latest = await fetcherRef.current(controller.signal, returning)
        if (controller.signal.aborted) return
        setData(latest)
        setError('')
      } catch (cause) {
        if (controller.signal.aborted) return
        setError(cause instanceof Error ? cause.message : 'Could not load settings.')
      } finally {
        schedule(latest)
      }
    }

    const onVisibility = () => {
      if (document.hidden) {
        window.clearTimeout(timer)
      } else {
        window.clearTimeout(timer)
        void run(true)
      }
    }

    void run(true)
    document.addEventListener('visibilitychange', onVisibility)
    return () => {
      controller.abort()
      window.clearTimeout(timer)
      document.removeEventListener('visibilitychange', onVisibility)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled, paused, revision, ...deps])

  return { data, setData, error, setError, reload }
}

export function useBrokerData(agent: AgentSummary, enabled: boolean, onToast?: (message: string) => void) {
  const path = '/' + agent.key + '/broker'
  const [busy, setBusy] = useState(false)
  const [actionError, setActionError] = useState('')
  const [notice, setNotice] = useState('')
  const [signInUrl, setSignInUrl] = useState('')

  const poll = useVisibilityPoll<BrokerReport>(
    (signal) => request<BrokerReport>(path, { signal }),
    { enabled, paused: busy, intervalMs: () => 10000 },
    [path, agent.registration],
  )

  const send: BrokerSend = useCallback(
    async (command) => {
      setBusy(true)
      setActionError('')
      setNotice('')
      setSignInUrl('')
      try {
        const next = await request<BrokerReport>(path, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ ...command, registration: agent.registration }),
        })
        poll.setData(next)
        poll.setError('')
        setSignInUrl(next.signIn ?? '')
        const message = next.signIn
          ? 'Complete sign-in on this Mac. Check Activity for the result.'
          : command.action === 'login'
            ? 'Opening the agent browser on your Mac.'
            : command.action === 'review'
              ? command.approve
                ? 'Action submitted. Check Activity for the provider result.'
                : 'Request declined.'
              : 'Saved.'
        setNotice(message)
        if (!next.signIn) onToast?.(message)
        return true
      } catch (cause) {
        setActionError(cause instanceof Error ? cause.message : 'Could not update broker controls.')
        return false
      } finally {
        setBusy(false)
      }
    },
    [agent.registration, onToast, path, poll],
  )

  return {
    report: poll.data,
    error: actionError || poll.error,
    loadError: poll.error,
    actionError,
    notice,
    signInUrl,
    busy,
    send,
    reload: useCallback(() => {
      setActionError('')
      poll.reload()
    }, [poll.reload]),
  }
}

export function useInferenceData(agent: AgentSummary, enabled: boolean, onToast?: (message: string) => void) {
  const path = '/' + agent.key + '/inference'
  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState('')

  const poll = useVisibilityPoll<InferenceSettings>(
    (signal, returning) =>
      request<InferenceSettings>(path, {
        signal,
        headers: returning && agent.harness === 'codex' ? { 'x-sky-check-codex': '1' } : undefined,
      }),
    {
      enabled,
      paused: saving,
      intervalMs: (latest) =>
        agent.harness === 'codex' &&
        (agent.status === 'running' || agent.status === 'degraded') &&
        (!latest?.codexSetup || latest.codexSetup.state === 'preparing')
          ? 2000
          : latest?.enabled && !latest.connected
            ? 4000
            : 15000,
    },
    [path, agent.registration, agent.harness, agent.revision],
  )

  const save = useCallback(
    async (
      update: {
        enabled: boolean
        dailyRequests?: number
        dailyImages?: number
        openRouterMaxPrice?: number
      },
      toastText = 'Saved model limits.',
    ) => {
      setSaving(true)
      setSaveError('')
      try {
        const next = await request<InferenceSettings>(path, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(update),
        })
        poll.setData(next)
        poll.setError('')
        onToast?.(toastText)
        return true
      } catch (cause) {
        setSaveError(
          cause instanceof Error ? cause.message : 'Could not update access. Check your Sky connection and retry.',
        )
        return false
      } finally {
        setSaving(false)
      }
    },
    [onToast, path, poll],
  )

  return {
    status: poll.data,
    error: poll.error,
    saveError,
    saving,
    save,
    reload: poll.reload,
  }
}

export function useSoftwareData(agent: AgentSummary, enabled: boolean, onToast?: (message: string) => void) {
  const path = '/' + agent.key + '/software'
  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState('')

  const poll = useVisibilityPoll<SoftwareReport>(
    async (signal) => {
      const result = await request<SoftwareReport>(path, { signal })
      if (result.registration !== agent.registration) {
        throw new Error('This agent has changed. Refresh Settings before managing software.')
      }
      return result
    },
    {
      enabled,
      paused: saving,
      intervalMs: (latest) => (latest?.running ? 2000 : 15000),
    },
    [path, agent.registration],
  )

  const send = useCallback(
    async (command: SoftwareCommand, toastText?: string) => {
      if (saving) return false
      setSaving(true)
      setSaveError('')
      try {
        const next = await request<SoftwareReport>(path, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(command),
        })
        poll.setData(next)
        poll.setError('')
        if (toastText) onToast?.(toastText)
        return true
      } catch (cause) {
        setSaveError(cause instanceof Error ? cause.message : 'Could not update software. Check the agent and retry.')
        return false
      } finally {
        setSaving(false)
      }
    },
    [onToast, path, poll, saving],
  )

  return {
    status: poll.data,
    error: poll.error,
    saveError,
    saving,
    send,
    reload: poll.reload,
  }
}

export function useMachineUsage(agent: AgentSummary, enabled: boolean) {
  const running = agent.status === 'running' || agent.status === 'degraded'
  const path = '/' + agent.key + '/usage'
  const poll = useVisibilityPoll<MachineSample>(
    (signal) => request<MachineSample>(path, { signal }),
    { enabled: enabled && running, intervalMs: () => 10000 },
    [path, agent.registration, running],
  )
  return {
    usage: running ? poll.data : undefined,
    failed: running && Boolean(poll.error),
    reload: poll.reload,
  }
}

export function useRepositoriesData(agent: AgentSummary, enabled: boolean) {
  const path = '/' + agent.key + '/repositories'
  const [busy, setBusy] = useState(false)
  const [actionError, setActionError] = useState('')
  const poll = useVisibilityPoll<RepositoryReport>(
    (signal) => request<RepositoryReport>(path, { signal }),
    { enabled, paused: busy, intervalMs: () => 30000 },
    [path, agent.registration],
  )

  const send = useCallback(
    async (input: WithoutRegistration<RepositoryAction>) => {
      setBusy(true)
      setActionError('')
      try {
        const next = await request<RepositoryReport>(path, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ ...input, registration: agent.registration }),
        })
        poll.setData(next)
        poll.setError('')
        return next
      } catch (cause) {
        setActionError(cause instanceof Error ? cause.message : 'Could not update repository.')
        return undefined
      } finally {
        setBusy(false)
      }
    },
    [agent.registration, path, poll],
  )

  return {
    report: poll.data,
    error: actionError || poll.error,
    clearError: () => setActionError(''),
    busy,
    send,
    reload: poll.reload,
  }
}

export function useAgentCollectionsData(agentKey: string, enabled: boolean) {
  const [data, setData] = useState<Overview>()
  const [error, setError] = useState('')
  const [revision, setRevision] = useState(0)

  useEffect(() => {
    if (!enabled) return
    const controller = new AbortController()
    void collectionRequest<Overview>('', undefined, controller.signal)
      .then((next) => {
        if (!controller.signal.aborted) {
          setData(next)
          setError('')
        }
      })
      .catch((cause) => {
        if (!controller.signal.aborted) setError(errorText(cause))
      })
    return () => controller.abort()
  }, [agentKey, enabled, revision])

  return {
    loaded: Boolean(data),
    collections: getAccess(data?.collections ?? [], agentKey),
    error,
    reload: () => setRevision((value) => value + 1),
  }
}
