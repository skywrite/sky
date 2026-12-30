import { type RefObject, useContext, useLayoutEffect } from 'react'
import {
  cardHoldsFunds,
  paymentFocus,
  type CardDecision,
  type OwnerCard,
  type PaymentList,
} from '#lib/money/cardProtocol.ts'
import type { PaymentChromeRequest } from '../shell/PaymentChrome.tsx'
import { PaymentPresenter } from '../shell/PaymentHost.tsx'

const api = '/money/_api/app-cards'
const usd = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' })

function presentation(card: OwnerCard, name: string, src?: string): PaymentChromeRequest {
  const amountLabel = usd.format(card.amountMinor / 100)
  const cap = usd.format(card.ceilingMinor / 100).replace(/\.00$/, '')
  const request: PaymentChromeRequest = {
    id: card.id,
    agent: { name, src },
    amountLabel,
    ceilingShortLabel: cap + ' max',
    providerLabel: 'Privacy.com',
    instrumentSummary: 'Single-use card · ' + cap + ' maximum',
    details: [
      { label: 'Funding source', value: card.funding },
      { label: 'Card limit', value: cap + ' for one checkout' },
      ...(card.checkoutOrigin ? [{ label: 'Requested checkout', value: card.checkoutOrigin }] : []),
    ],
  }
  switch (card.status) {
    case 'pending':
      return request
    case 'issuing':
      return { ...request, status: 'authorizing' }
    case 'authorized':
      return {
        ...request,
        status: 'authorized',
        statusDetail: 'Card ready for checkout. Order confirmation comes from ' + name + '.',
      }
    case 'released':
      return {
        ...request,
        status: 'authorized',
        statusTitle: 'Card released to ' + name,
        statusDetail: 'Check the app for order confirmation.',
      }
    case 'closing':
      return {
        ...request,
        status: 'authorizing',
        statusTitle: 'Closing unused card…',
        statusDetail: 'This request was withdrawn.',
      }
    case 'charged':
      return { ...request, status: 'authorized', statusTitle: 'Privacy reported a charge for ' + name + '’s card.' }
    case 'closed':
      return { ...request, status: 'declined', statusTitle: 'Card closed', statusDetail: 'Privacy reported no charge.' }
    case 'declined':
      return { ...request, status: 'declined' }
    case 'uncertain':
      return { ...request, status: 'authorizing', statusTitle: 'Checking card status', statusDetail: card.error }
    case 'failed':
      return { ...request, status: 'declined', statusTitle: 'Card unavailable', statusDetail: card.error }
  }
}

// The opaque frame identifies the displayed item. Never take payment terms, identity or a decision from it.
export function useAppPayments(
  iframe: RefObject<HTMLIFrameElement | null>,
  frame: string | undefined,
  slug: string,
  registration: string,
  fragment: string,
  src?: string,
) {
  const present = useContext(PaymentPresenter)
  useLayoutEffect(() => {
    if (!frame) return
    const headers = { 'X-Sky-App-Frame': frame, 'Content-Type': 'application/json' }
    let generation = 0
    let current: string | undefined
    let expected: OwnerCard | undefined
    let navigation: ReturnType<typeof setTimeout> | undefined
    let timer: ReturnType<typeof setTimeout> | undefined
    let notification: string | undefined
    function clear() {
      generation++
      current = undefined
      notification = undefined
      clearTimeout(timer)
      present(null)
    }
    function message(e: MessageEvent) {
      const app = iframe.current?.contentWindow
      if (!app || e.source !== app || e.origin !== 'null') return
      const data = paymentFocus.safeParse(e.data)
      if (!data.success) return
      const { id, focus } = data.data
      if (!id || !focus) return clear()
      if (expected && (expected.id !== id || expected.focus !== focus)) return
      clearTimeout(navigation)
      expected = undefined
      if (current === id + '/' + focus) return
      clear()
      current = id + '/' + focus
      let failure: string | undefined
      let last: PaymentChromeRequest | undefined
      async function refresh() {
        if (current !== id + '/' + focus) return
        const turn = generation
        try {
          const response = await fetch(api + '?id=' + encodeURIComponent(id!), {
            headers,
            cache: 'no-store',
            signal: AbortSignal.timeout(8000),
          })
          if (!response.ok) throw new Error()
          const list: PaymentList = await response.json()
          if (turn !== generation) return
          const { cards, agent } = list
          const index = cards.findIndex((c) => c.id === id && c.focus === focus)
          const card = cards[index]
          if (list.registration !== registration || list.slug !== slug || !card) return clear()
          const request = presentation(card, agent, src)
          last = request
          const pending = card.status === 'pending'
          if (notification !== card.status) {
            notification = card.status
            app!.postMessage({ type: 'sky.payment.status', id, focus, status: card.status }, '*')
          }
          function change(offset: number) {
            if (turn !== generation) return
            const next = cards[(index + offset + cards.length) % cards.length]!
            clear()
            expected = next
            navigation = setTimeout(() => {
              expected = undefined
            }, 8000)
            app!.postMessage({ type: 'sky.payment.show', id: next.id, focus: next.focus }, '*')
          }
          async function decide(action: CardDecision['action']) {
            if (turn !== generation || !pending) return
            const decision = ++generation
            clearTimeout(timer)
            present({
              request: {
                ...request,
                status: 'authorizing',
                statusTitle: action === 'decline' ? 'Declining request…' : undefined,
                statusDetail: action === 'decline' ? 'No card will be requested.' : undefined,
              },
            })
            const body: CardDecision = {
              action,
              slug,
              focus: card.focus,
              id: card.id,
              amountMinor: card.amountMinor,
              ceilingMinor: card.ceilingMinor,
            }
            try {
              const response = await fetch(api, {
                method: 'POST',
                headers,
                body: JSON.stringify(body),
                signal: AbortSignal.timeout(30000),
              })
              failure = response.ok ? undefined : (await response.json()).message
            } catch {
              failure = 'Sky could not confirm the decision. Check the current request before trying again.'
            }
            if (decision === generation) void refresh()
          }
          present({
            request: pending && failure ? { ...request, status: 'error', errorMessage: failure } : request,
            onAuthorize: pending ? () => void decide('authorize') : undefined,
            onDecline: pending ? () => void decide('decline') : undefined,
            onDismiss: () => {
              if (turn === generation) clear()
            },
            queue:
              cards.length > 1
                ? { index, total: cards.length, onNext: () => change(1), onPrevious: () => change(-1) }
                : undefined,
          })
          if (!pending && !cardHoldsFunds(card)) return
        } catch {
          if (turn !== generation) return
          generation++
          // Keep the verified amount visible through connection loss, with decisions disabled.
          present(
            last
              ? {
                  request: {
                    ...last,
                    status: 'error',
                    errorMessage: 'Sky couldn’t verify this payment. Checking again before accepting a decision.',
                  },
                }
              : null,
          )
        }
        timer = setTimeout(refresh, 4000)
      }
      void refresh()
    }
    window.addEventListener('message', message)
    return () => {
      clearTimeout(navigation)
      window.removeEventListener('message', message)
      clear()
    }
  }, [iframe, frame, slug, registration, fragment, src, present])
}
