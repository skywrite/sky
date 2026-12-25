import { useCallback, useEffect, useState } from 'react'

export async function moneyRequest<T>(
  path: string,
  methodOrInit: 'GET' | 'POST' | 'PUT' | 'DELETE' | { method?: string; body?: string } = 'GET',
  body?: unknown,
): Promise<T> {
  const isInit = typeof methodOrInit === 'object'
  const method = isInit ? (methodOrInit.method ?? 'GET') : methodOrInit
  const rawBody = isInit ? methodOrInit.body : body !== undefined ? JSON.stringify(body) : undefined
  const response = await fetch(`/money/_api${path}`, {
    method,
    ...(rawBody !== undefined
      ? {
          headers: { 'Content-Type': 'application/json' },
          body: rawBody,
        }
      : {}),
  })
  const data = (await response.json().catch(() => null)) as { message?: string } | null
  if (!response.ok) {
    throw new Error(data?.message || `Money request failed (${response.status}).`)
  }
  return data as T
}

const HIDE_KEY = 'sky:money:hideAmounts'
const HIDE_EVENT = 'sky:money:hide-changed'

function readHide(): boolean {
  try {
    return localStorage.getItem(HIDE_KEY) === '1'
  } catch {
    return false
  }
}

/** Shared privacy toggle ("Hide amounts") persisted per browser across every Money view. */
export function useHideAmounts(): [boolean, () => void] {
  const [hidden, setHidden] = useState(readHide)

  useEffect(() => {
    const sync = () => setHidden(readHide())
    window.addEventListener(HIDE_EVENT, sync)
    window.addEventListener('storage', sync)
    return () => {
      window.removeEventListener(HIDE_EVENT, sync)
      window.removeEventListener('storage', sync)
    }
  }, [])

  const toggle = useCallback(() => {
    const next = !readHide()
    try {
      localStorage.setItem(HIDE_KEY, next ? '1' : '0')
    } catch {
      /* Optional preference. */
    }
    setHidden(next)
    window.dispatchEvent(new Event(HIDE_EVENT))
  }, [])

  return [hidden, toggle]
}
