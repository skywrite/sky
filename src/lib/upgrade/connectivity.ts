import * as path from 'node:path'
import { readJson, writeJson } from '#lib/jobs/files.ts'
import { fetchTimeoutMs, lookupTimeoutMs, type RemoteFailure, type RemoteHeadError } from './git.ts'
import type { Installation } from './state.ts'

export const intervalMs = 60_000
const retries = [5000, 15_000, 30_000]
const warnAfterMs = 15 * intervalMs
const file = (install: Installation) => path.join(install.state, 'connectivity.json')

interface Connectivity {
  lastSuccessAt: number | null
  lastFailure?: { at: number; kind: RemoteFailure; operation: RemoteHeadError['operation'] }
  consecutiveFailures: number
  activeMs: number
  retryAt?: number
}

export const connectivity = (install: Installation) => readJson<Connectivity>(file(install))

// Only the updater holding the upgrade lock writes these records. The supervisor
// can schedule the next attempt after a restart without keeping that lock open.
export async function connected(install: Installation, at: number) {
  const previous = await connectivity(install)
  await writeJson(file(install), {
    lastSuccessAt: at,
    lastFailure: previous?.lastFailure,
    consecutiveFailures: 0,
    activeMs: 0,
  } satisfies Connectivity)
}

export async function disconnected(install: Installation, error: RemoteHeadError, started: number, at: number) {
  const previous = await connectivity(install)
  const failures = previous?.consecutiveFailures ?? 0
  // Count time spent checking and short gaps between attempts. A sleeping host,
  // a stopped watcher or a closed overnight window cannot age a warning.
  const gap = failures && previous?.lastFailure ? started - previous.lastFailure.at : 0
  const elapsed = at - started
  const timeout = lookupTimeoutMs + (error.operation === 'fetch' ? fetchTimeoutMs : 0)
  const activeMs =
    (previous?.activeMs ?? 0) +
    (gap > 0 && gap <= intervalMs * 1.5 ? gap : 0) +
    (elapsed > 0 && elapsed <= timeout + 5000 ? elapsed : 0)
  const base = retries[failures]
  const delay = base ? Math.round(base * (0.9 + Math.random() * 0.2)) : intervalMs
  await writeJson(file(install), {
    lastSuccessAt: previous?.lastSuccessAt ?? null,
    lastFailure: { at, kind: error.kind, operation: error.operation },
    consecutiveFailures: failures + 1,
    activeMs,
    retryAt: error.retryable ? at + delay : undefined,
  } satisfies Connectivity)
  return !error.retryable || activeMs >= warnAfterMs
}
