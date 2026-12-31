import type { Page } from 'playwright'
import { z } from 'zod'
import { oneTimeCodeSelectors } from '#lib/browser/signIn/codeSelectors.ts'
import { waitForBrowserStep } from '#lib/browser/task/waitForPerson.ts'
import { validatePublicHttpsUrl } from '#lib/money/urlGuard.ts'
import { answer, session, type contact } from './browserHandoff.ts'

type Transport = (command: z.infer<typeof contact>) => Promise<unknown>
const post: Transport = async (command) => {
  const response = await fetch('http://127.0.0.1:9999/agents/_api/_self/browser-handoffs/session', {
    method: 'POST',
    redirect: 'error',
    signal: AbortSignal.timeout(3000),
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(command),
  })
  if (!response.ok) throw new Error('Browser handoff unavailable.')
  return response.json()
}

type Options = {
  /** Independently checked top-level origin. For an embedded code field also pin its provider. */
  origin: string
  fieldOrigin?: string
  /** For an out-of-band step such as confirming on a phone, check again without entering anything. */
  mode?: 'code' | 'external'
  signal?: AbortSignal
}

const poll = z.strictObject({ answer: answer.optional() })
const unavailable = (note: string) => ({ continued: false, note })
const changed = 'Browser verification interrupted. Inspect the current tab and prior effects before continuing.'

// Deliberately narrower than sign-in redaction. A PIN, CVC or generic "code" box is not an OTP target.
const selector = oneTimeCodeSelectors.map((part) => part + ':visible').join(', ')

async function capture(page: Page, origin: string) {
  if (validatePublicHttpsUrl(origin)?.origin !== origin) return
  const frames = page.frames().filter((frame) => validatePublicHttpsUrl(frame.url())?.origin === origin)
  const fields = (await Promise.all(frames.map((frame) => frame.locator(selector).elementHandles()))).flat()
  try {
    if (!fields.length || fields.length > 10) return
    const field = fields[0]
    const frame = await field.ownerFrame()
    if (!frame || frame.page() !== page) return
    // The private key and plaintext stay in the original browser document. Like payment autofill,
    // this keeps secrets out of normal tool I/O. The site and VM still control their browser.
    return await field.evaluateHandle(
      async (node, { origin, selector, count }) => {
        if (!(node instanceof HTMLInputElement)) throw new Error()
        const input = node
        const url = location.href
        const form = input.form
        const action = form?.action
        // A split code must start at the marked input and occupy one group of single-digit siblings.
        const group = input.parentElement
        const split = input.maxLength === 1
        const boxes = split
          ? [...group!.querySelectorAll(':scope > input')].map((el) => {
              if (
                !(el instanceof HTMLInputElement) ||
                el.maxLength !== 1 ||
                (!el.matches(selector) && el.inputMode !== 'numeric')
              )
                throw new Error()
              return el
            })
          : [input]
        if (
          boxes[0] !== input ||
          boxes.filter((box) => box.matches(selector)).length !== count ||
          (split && (boxes.length < 4 || boxes.length > 10))
        )
          throw new Error()
        const identity = (box: HTMLInputElement) =>
          [box.type, box.name, box.id, box.autocomplete, box.inputMode, box.maxLength, box.ariaLabel].join('\n')
        const initial = boxes.map(identity)
        const editable = (box: HTMLInputElement, index: number) =>
          box.isConnected &&
          box.parentElement === group &&
          box.form === form &&
          initial[index] === identity(box) &&
          ['text', 'tel', 'number', 'password'].includes(box.type) &&
          !/(?:cc-|current-password|new-password)/i.test(box.autocomplete) &&
          !box.matches(':disabled, [readonly]') &&
          !box.value &&
          box.getClientRects().length > 0 &&
          getComputedStyle(box).visibility === 'visible'
        const sameGroup = () => {
          if (!split) return true
          const groupInputs = group!.querySelectorAll(':scope > input')
          return groupInputs.length === boxes.length && boxes.every((box, i) => groupInputs[i] === box)
        }
        const current = () =>
          location.origin === origin &&
          location.href === url &&
          form?.action === action &&
          input.matches(selector) &&
          sameGroup() &&
          boxes.every(editable)
        if (!current()) throw new Error()
        const keys = await crypto.subtle.generateKey(
          { name: 'RSA-OAEP', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' },
          false,
          ['encrypt', 'decrypt'],
        )
        const spki = await crypto.subtle.exportKey('spki', keys.publicKey)
        const publicKey = btoa(String.fromCharCode(...new Uint8Array(spki)))
        async function enter(sealed: string, id: string) {
          const bytes = await crypto.subtle.decrypt(
            { name: 'RSA-OAEP', label: new TextEncoder().encode(id) },
            keys.privateKey,
            Uint8Array.from(atob(sealed), (c) => c.charCodeAt(0)),
          )
          const code = new TextDecoder().decode(bytes)
          if (
            !current() ||
            !/^[0-9]{4,10}$/.test(code) ||
            (split
              ? code.length !== boxes.length
              : (input.maxLength > 0 && code.length > input.maxLength) || code.length < input.minLength)
          )
            return false
          // Use the browser setter so controlled inputs receive a normal edit. Never click or submit.
          const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
          if (!setter) return false
          for (const [index, box] of boxes.entries()) {
            if (!sameGroup() || !editable(box, index) || location.href !== url || form?.action !== action) return false
            setter.call(box, split ? code[index] : code)
            box.dispatchEvent(new Event('input', { bubbles: true }))
            box.dispatchEvent(new Event('change', { bubbles: true }))
          }
          return true
        }
        return { publicKey, digits: split ? boxes.length : undefined, current, enter }
      },
      { origin, selector: oneTimeCodeSelectors.join(', '), count: fields.length },
    )
  } finally {
    await Promise.allSettled(fields.map((field) => field.dispose()))
  }
}

/** Private VM Playwright handoff. Keep the caller's own tab alive and return only the usual wait_for_person result. */
export async function waitForPerson(page: Page, options: Options, send: Transport = post) {
  const { origin, signal } = options
  const href = page.url()
  if (signal?.aborted || page.isClosed() || validatePublicHttpsUrl(href)?.origin !== origin) return unavailable(changed)
  const fieldOrigin = options.fieldOrigin ?? origin
  const external = options.mode === 'external'
  const document = await page.evaluateHandle(() => window.document).catch(() => null)
  if (!document) return unavailable(changed)
  const handle = external ? undefined : await capture(page, fieldOrigin).catch(() => undefined)
  let active: z.infer<typeof session> | undefined
  let delivered = false
  const current = async () =>
    !signal?.aborted &&
    !page.isClosed() &&
    page.url() === href &&
    (await document.evaluate((doc) => doc === window.document)) &&
    (!handle || (await handle.evaluate((target) => target.current())))
  try {
    if (!external && !handle)
      return unavailable(
        'No unambiguous empty verification control at the expected origin. Inspect the challenge without requesting a new code.',
      )
    if (!(await current())) return unavailable(changed)
    const field = handle
      ? { origin: fieldOrigin, ...(await handle.evaluate(({ publicKey, digits }) => ({ publicKey, digits }))) }
      : undefined
    const opened = session.parse(await send({ op: 'open', target: { origin, field } }))
    active = opened
    return await waitForBrowserStep(async () => {
      while (await current()) {
        const { answer } = poll.parse(await send({ op: 'poll', ...opened }))
        if (answer) {
          if (answer.action === 'stop') {
            delivered = true
            return false
          }
          if (!(await current())) break
          delivered =
            answer.action === 'check'
              ? external
              : !!handle &&
                (await handle.evaluate((target, args) => target.enter(args.sealed, args.id), {
                  sealed: answer.sealed,
                  id: opened.id,
                }))
          if (delivered) return true
          break
        }
        await new Promise((resolve) => setTimeout(resolve, 500))
      }
      throw new Error(changed)
    })
  } catch {
    // Never return page exceptions, browser call logs or private transport data.
    return unavailable(changed)
  } finally {
    if (active) await send({ op: 'close', ...active, delivered }).catch(() => undefined)
    await Promise.allSettled([handle?.dispose(), document.dispose()])
  }
}

export { waitForPerson as wait_for_person }
