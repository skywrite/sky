import { useEffect, useState } from 'react'
import {
  followUpSeparator,
  type Interpretation,
  type QueryExchange,
  type QueryPlan,
} from '../../../service/handler/collections/types.ts'
import { request } from './api.ts'

export type Refinement = { text: string; previous?: QueryPlan; count?: number }

function requestKey(value: string, edits: Refinement[]) {
  let q = value.trim()
  const history: QueryExchange[] = []
  for (const { previous, text } of edits) {
    if (previous) {
      history.push({ request: q, graphql: previous.rule[2] })
      q = text
    } else {
      // A saved rule records the final query only. Never manufacture earlier model replies.
      q += followUpSeparator + text
    }
  }
  return JSON.stringify({ q, history })
}

export function useCollectionQuery(value: string, edits: Refinement[]) {
  const key = requestKey(value, edits)
  const [last, set] = useState<Interpretation & { key: string; failed?: boolean }>()
  const result = last?.key === key ? last : undefined
  const pending = value.trim().length >= 3 && !result
  const delay = edits.length ? 0 : 260
  useEffect(() => {
    if (!pending) return
    const controller = new AbortController()
    const timer = window.setTimeout(() => {
      const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(4000)])
      void request<Interpretation>('interpret', JSON.parse(key), signal)
        .then(({ plan }) => {
          if (!controller.signal.aborted) set({ key, plan })
        })
        .catch(() => {
          if (!controller.signal.aborted) set({ key, plan: null, failed: true })
        })
    }, delay)
    return () => {
      controller.abort()
      window.clearTimeout(timer)
    }
  }, [key, delay, pending])
  // Reuse the reviewed query itself. A second model call might change its membership.
  function restore(request: string, edits: Refinement[], plan?: QueryPlan) {
    set(plan ? { key: requestKey(request, edits), plan } : undefined)
  }
  return { plan: result?.plan, failed: result?.failed, pending, retry: () => set(undefined), restore }
}
