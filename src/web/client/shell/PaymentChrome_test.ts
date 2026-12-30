import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { assert, test } from '#test'
import { PaymentChrome, type PaymentChromeRequest } from './PaymentChrome.tsx'

const sampleRequest: PaymentChromeRequest = {
  id: 'pay-sample-1',
  agent: { name: 'Atlas' },
  amountLabel: '$120.50',
  ceilingShortLabel: '$121 max',
  providerLabel: 'Privacy.com',
  instrumentSummary: 'Single-use Privacy card · $121 maximum',
  details: [
    { label: 'Card issuer', value: 'Privacy.com · Single-use' },
    { label: 'Funding source', value: 'Checking •••• 0000' },
  ],
}

test('PaymentChrome keeps the shell in a stable content slot while idle', () => {
  const html = renderToStaticMarkup(
    createElement(PaymentChrome, { request: null }, createElement('div', { className: 'sky-app' }, 'App')),
  )

  assert({
    given: 'no active payment request',
    should: 'render only children without the payment frame or bar',
    actual: html,
    expected:
      '<div class="sky-payment-idle"><div class="sky-payment-content"><div class="sky-app">App</div></div></div>',
  })
})

test('PaymentChrome frames the app shell with Sky provenance, hero amount, and Privacy.com card summary', () => {
  const html = renderToStaticMarkup(
    createElement(
      PaymentChrome,
      {
        request: sampleRequest,
        queue: { index: 0, total: 2, onNext: () => {} },
      },
      createElement('div', { className: 'sky-app' }, 'Shell'),
    ),
  )

  assert({
    given: 'a pending Privacy.com agent payment request wrapping the app shell',
    should: 'render the outer payment frame, Sky provenance lockup, hero amount, queue pager, and actions',
    actual: {
      hasFrame: html.includes('class="sky-payment-frame"'),
      hasContentSlot: html.includes('class="sky-payment-content"'),
      hasProvenance: html.includes('Presented by Sky'),
      hasHeading: html.includes('Atlas is requesting $120.50'),
      hasProvider: html.includes('Privacy.com'),
      hasInstrument: html.includes('Single-use Privacy card · $121 maximum'),
      hasHeroAmount: html.includes('class="sky-payment-amount">$120.50</span>'),
      hasCeiling: html.includes('class="sky-payment-ceiling">$121 max</span>'),
      hasAuthorize: html.includes('Authorize $120.50'),
      hasDecline: html.includes('Decline'),
      hasQueue: html.includes('1 of 2 requests'),
      hasDetailsButton: html.includes('aria-expanded="false"'),
    },
    expected: {
      hasFrame: true,
      hasContentSlot: true,
      hasProvenance: true,
      hasHeading: true,
      hasProvider: true,
      hasInstrument: true,
      hasHeroAmount: true,
      hasCeiling: true,
      hasAuthorize: true,
      hasDecline: true,
      hasQueue: true,
      hasDetailsButton: true,
    },
  })
})

test('PaymentChrome renders authorizing, authorized, declined, error, and standalone states', () => {
  const standalone = renderToStaticMarkup(createElement(PaymentChrome, { request: sampleRequest }))
  const authorizing = renderToStaticMarkup(
    createElement(PaymentChrome, { request: { ...sampleRequest, status: 'authorizing' } }),
  )
  const authorized = renderToStaticMarkup(
    createElement(PaymentChrome, {
      request: {
        ...sampleRequest,
        status: 'authorized',
        statusDetail: 'Single-use Privacy card •••• 0000 · $121 maximum',
      },
      onDismiss: () => {},
    }),
  )
  const declined = renderToStaticMarkup(
    createElement(PaymentChrome, {
      request: { ...sampleRequest, status: 'declined', statusDetail: 'No Privacy card was issued.' },
    }),
  )
  const errored = renderToStaticMarkup(
    createElement(PaymentChrome, {
      request: { ...sampleRequest, status: 'error', errorMessage: 'Privacy declined card issuance.' },
    }),
  )

  assert({
    given: 'each lifecycle state and standalone rendering without children',
    should: 'render the matching status copy, controls, and error alert cleanly',
    actual: {
      standaloneOmitsFrame: !standalone.includes('sky-payment-frame') && standalone.includes('sky-payment-bar'),
      authorizingText: authorizing.includes('Authorizing $120.50…'),
      authorizedText:
        authorized.includes('Authorized $120.50 for Atlas') &&
        authorized.includes('Single-use Privacy card •••• 0000') &&
        authorized.includes('Done'),
      declinedText:
        declined.includes('Declined $120.50 request from Atlas') && declined.includes('No Privacy card was issued.'),
      errorShowsAlertAndRetry:
        errored.includes('role="alert"') &&
        errored.includes('Privacy declined card issuance.') &&
        errored.includes('Authorize $120.50'),
    },
    expected: {
      standaloneOmitsFrame: true,
      authorizingText: true,
      authorizedText: true,
      declinedText: true,
      errorShowsAlertAndRetry: true,
    },
  })
})
