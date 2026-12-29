import { useEffect, useState } from 'react'
import { BUILTIN_THEMES, type BuiltinThemeMeta, type ResolvedSlideTheme } from '#lib/views/themeTypes.ts'

export interface SlideThemesSnapshot {
  defaultTheme: string | null
  builtin: readonly BuiltinThemeMeta[]
  themes: ResolvedSlideTheme[]
  loaded: boolean
}

let currentSnapshot: SlideThemesSnapshot = {
  defaultTheme: null,
  builtin: BUILTIN_THEMES,
  themes: [],
  loaded: false,
}

let inflight: Promise<SlideThemesSnapshot> | null = null
const listeners = new Set<(snap: SlideThemesSnapshot) => void>()

function emit(next: SlideThemesSnapshot) {
  currentSnapshot = next
  for (const listener of listeners) listener(next)
}

export async function refreshSlideThemes(): Promise<SlideThemesSnapshot> {
  if (inflight) return inflight
  inflight = fetch('/apps/_api/themes', { cache: 'no-store' })
    .then(async (res) => {
      if (!res.ok) return currentSnapshot
      const json = (await res.json().catch(() => null)) as {
        defaultTheme?: string | null
        builtin?: BuiltinThemeMeta[]
        themes?: ResolvedSlideTheme[]
      } | null
      if (!json) return currentSnapshot
      const next: SlideThemesSnapshot = {
        defaultTheme: typeof json.defaultTheme === 'string' ? json.defaultTheme : null,
        builtin: Array.isArray(json.builtin) && json.builtin.length ? json.builtin : BUILTIN_THEMES,
        themes: Array.isArray(json.themes) ? json.themes : [],
        loaded: true,
      }
      emit(next)
      return next
    })
    .catch(() => {
      if (!currentSnapshot.loaded) {
        emit({ ...currentSnapshot, loaded: true })
      }
      return currentSnapshot
    })
    .finally(() => {
      inflight = null
    })
  return inflight
}

export function notifySlideThemesChanged() {
  void refreshSlideThemes()
}

export function useSlideThemes(): SlideThemesSnapshot {
  const [snap, setSnap] = useState<SlideThemesSnapshot>(currentSnapshot)

  useEffect(() => {
    listeners.add(setSnap)
    if (!currentSnapshot.loaded) void refreshSlideThemes()
    else setSnap(currentSnapshot)
    return () => {
      listeners.delete(setSnap)
    }
  }, [])

  return snap
}
