import { AsyncLocalStorage } from 'node:async_hooks'

/**
 * Set while a voice call runs one of its tools. Someone is on the line waiting for that work, so a step inside it
 * may pay for Sol's Ultrafast tier, six times the standard price. Everything else — a typed chat, a save, an
 * import — runs on the model it would use without the tier.
 */
const voiceCall = new AsyncLocalStorage<true>()

/** Run `work` as part of a voice call: the steps it reaches may choose speed. */
export function duringVoiceCall<T>(work: () => T): T {
  return voiceCall.run(true, work)
}

/** True inside work a voice call is waiting on. */
export function inVoiceCall(): boolean {
  return voiceCall.getStore() === true
}
