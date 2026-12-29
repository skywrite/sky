import { useCallback, useEffect, useRef, useState } from 'react'
import type { AppChoice, AppDecision, ChoiceState } from '#lib/views/decisions.ts'
import type { CompiledViewPayload } from '../views/ViewFrame.tsx'

type Target = CompiledViewPayload['feedback']

export function useAppChoices(endpoint: string) {
  const [item, show] = useState<AppChoice | null>(null)
  const [state, setState] = useState<ChoiceState>()
  const [error, setError] = useState<string>()
  const [saving, setSaving] = useState(false)
  const failed = useRef<AppDecision | undefined>(undefined)
  const target = useRef<Target>(undefined)
  const generation = useRef(0)
  const committing = useRef(false)

  const submit = useCallback(
    async (choice?: AppDecision) => {
      const to = target.current
      if (!to || committing.current) return
      const current = ++generation.current
      if (choice) {
        committing.current = true
        setSaving(true)
      }
      setError(undefined)
      try {
        const response = await fetch(endpoint.replace(/\/view$/, '/choices'), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ registration: to.registration, revision: to.revision, choice }),
        })
        const data = (await response.json()) as ChoiceState & { message?: string }
        if (current !== generation.current) return
        if (!response.ok || !data.choices) throw new Error(data.message || 'Sky could not verify your choice.')
        failed.current = undefined
        setState(data)
        if (data.error) setError(data.error)
      } catch (cause) {
        if (current !== generation.current) return
        failed.current = choice
        setError(cause instanceof Error ? cause.message : 'Could not verify your choice. Retry to check.')
      } finally {
        if (current === generation.current && choice) {
          committing.current = false
          setSaving(false)
        }
      }
    },
    [endpoint],
  )
  const initialize = useCallback((to: Target) => {
    ++generation.current
    target.current = to
    failed.current = undefined
    committing.current = false
    setSaving(false)
    setState(to?.state)
    setError(undefined)
    show(null)
  }, [])
  // The local write advances the app immediately. Delivery is separate and ordered by the host.
  useEffect(() => {
    if (!state?.pending || saving || error) return
    const timer = setTimeout(() => void submit(), 100)
    return () => clearTimeout(timer)
  }, [state, saving, error, submit])
  function choose(selected: Pick<AppChoice, 'id' | 'title'>, value: string | null) {
    if (!target.current || failed.current) return
    void submit({
      id: selected.id,
      title: selected.title,
      value,
      revision: target.current.revision,
      requestId: crypto.randomUUID(),
    })
  }
  return {
    initialize,
    item,
    show,
    state,
    choose,
    saving,
    error,
    blocked: saving || !!failed.current,
    retry: () => void submit(failed.current),
  }
}
