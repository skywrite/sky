import process from 'node:process'
import { participate } from '#lib/upgrade/gate.ts'
import { hold } from '#service/activity.ts'

type Session = {
  admitted: Promise<() => void>
  release: () => void
  timer?: ReturnType<typeof setTimeout>
  writes: number
}

/** All viewers of one app renew the same hold. Closing one tab cannot release another's hold.
 * Keep admission atomic with the standalone updater, even before the service's next activity check. */
export function appActivity(onIdle: (key: string) => void, graceMs = 60_000, root = process.env.SKY_UPGRADE_ROOT) {
  const sessions = new Map<string, Session>()
  let closed = false

  function finish(key: string, state: Session) {
    if (sessions.get(key) !== state || state.timer || state.writes) return
    sessions.delete(key)
    state.release()
    if (!closed) onIdle(key)
  }

  function acquire(key: string, title: string) {
    if (closed) throw new Error('The app connection has closed.')
    const active = sessions.get(key)
    if (active) return active
    const release = hold('Using ' + title)
    const admitted = root ? participate(root, 'app', false, title) : Promise.resolve(() => {})
    const state: Session = {
      admitted,
      writes: 0,
      release: () => {
        release()
        void admitted.then(
          (leave) => leave(),
          () => {},
        )
      },
    }
    sessions.set(key, state)
    void admitted.catch(() => {
      if (sessions.get(key) !== state) return
      clearTimeout(state.timer)
      sessions.delete(key)
      release()
      if (!closed) onIdle(key)
    })
    return state
  }

  return {
    active: (key: string) => sessions.has(key),
    async viewing(key: string, title: string) {
      const state = acquire(key, title)
      clearTimeout(state.timer)
      state.timer = setTimeout(() => {
        state.timer = undefined
        finish(key, state)
      }, graceMs)
      state.timer.unref()
      await state.admitted
    },
    async writing(key: string, title: string) {
      const state = acquire(key, title)
      state.writes++
      await state.admitted
      let done = false
      return () => {
        if (done) return
        done = true
        state.writes--
        finish(key, state)
      }
    },
    close() {
      closed = true
      for (const state of sessions.values()) {
        clearTimeout(state.timer)
        state.release()
      }
      sessions.clear()
    },
  }
}
