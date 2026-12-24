type Check = (text: string, signal: AbortSignal) => Promise<string>
type Checked = { heard: string; corrected: string }

const key = (s: string) => s.trim().replace(/[.,;:!?]+$/, '')

// A completed turn often just adds a full stop. Reuse the correction, including
// when the speaker has continued, but never replace the start of a longer word.
function join({ heard, corrected }: Checked, speech: string) {
  if (key(heard) === key(speech)) return corrected
  if (speech.startsWith(heard) && !/[\p{L}\p{M}\p{N}'’-]/u.test(speech.charAt(heard.length)))
    return corrected + speech.slice(heard.length)
}

/** One recording, at most one spelling request and one pending snapshot.
 * Streaming words never postpone the timer or wait behind a model call. */
export class LiveNameCheck {
  private latest = ''
  private checked?: Checked
  private active?: { heard: string; result: Promise<string>; controller: AbortController }
  private timer?: number
  private stopped = false
  private last = ''
  private next = 0

  constructor(
    private check: Check,
    private publish: () => void,
  ) {}

  read(speech: string, listening: boolean) {
    this.latest = speech
    if (listening) this.schedule()
    return (this.checked && join(this.checked, speech)) ?? speech
  }

  private schedule() {
    if (
      this.stopped ||
      this.timer !== undefined ||
      this.active ||
      !this.latest.trim() ||
      key(this.latest) === key(this.last)
    )
      return
    this.timer = window.setTimeout(
      () => {
        this.timer = undefined
        const heard = this.latest
        if (!heard.trim() || key(heard) === key(this.last)) return
        this.last = heard
        this.next = performance.now() + 1500
        const request = this.start(heard)
        void request.result
          .then(
            (corrected) => {
              if (this.stopped || this.active !== request) return
              const checked = { heard, corrected }
              if (join(checked, this.latest) === undefined) return
              this.checked = checked
              this.publish()
            },
            () => {
              // The next phrase or the final transcript can retry a failed check.
            },
          )
          .finally(() => {
            if (this.active === request) this.active = undefined
            this.schedule()
          })
      },
      this.last ? Math.max(0, this.next - performance.now()) : 500,
    )
  }

  private start(heard: string) {
    const controller = new AbortController()
    const result = this.check(heard, AbortSignal.any([controller.signal, AbortSignal.timeout(6000)]))
    return (this.active = { heard, controller, result })
  }

  async finish(heard: string) {
    this.stopped = true
    window.clearTimeout(this.timer)
    if (this.checked && key(this.checked.heard) === key(heard)) return this.checked.corrected
    if (this.active && key(this.active.heard) === key(heard)) return this.active.result
    this.active?.controller.abort()
    return this.start(heard).result
  }

  cancel() {
    this.stopped = true
    window.clearTimeout(this.timer)
    this.active?.controller.abort()
  }
}
