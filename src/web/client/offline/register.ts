/** Where the service serves the worker (web/bundle.ts, OFFLINE_WORKER). */
export const WORKER_URL = '/sw.js'

/** The names the Mac that runs Sky answers to for its own browsers (service/handler/localRequest.ts). */
const THIS_MAC = new Set(['localhost', '127.0.0.1', '[::1]'])

/**
 * Whether the page was opened from another device than the Mac that runs Sky: a phone or a second
 * computer, reaching the Mac over the network. Only there can the Mac be out of reach while the
 * page is wanted. On the Mac itself the service is next door, and a saved copy would only hide a
 * restart behind an older app.
 */
export function openedFromAfar(hostname: string): boolean {
  return !THIS_MAC.has(hostname)
}

/** Starts the worker that keeps the app for when the Mac is out of reach (savedApp.ts). */
export function keepAppInReach(): void {
  if (!openedFromAfar(location.hostname) || !('serviceWorker' in navigator)) return
  // A worker that fails to start costs nothing: the page works as before and the next visit tries again.
  navigator.serviceWorker.register(WORKER_URL).catch(() => {})
}
