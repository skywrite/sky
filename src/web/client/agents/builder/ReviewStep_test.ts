import { assert, test } from '#test'
import { blank } from './brief.ts'
import { activeDefaultsSummary } from './ReviewStep.tsx'

test('activeDefaultsSummary discloses high-autonomy and unlimited-model defaults and updates dynamically', () => {
  const initial = blank()
  assert({
    given: 'the default New Agent draft',
    should: 'clearly state autonomous execution, auto-completion, and unlimited shared AI connections',
    actual: activeDefaultsSummary(initial),
    expected: 'Starts work from the brief · Auto-completes verified work · Uses your AI connections (no daily limit)',
  })

  assert({
    given: 'an owner enabling approach checks, final review, and daily model limits',
    should: 'reflect each change immediately in the summary line',
    actual: activeDefaultsSummary({
      ...initial,
      checkFirst: true,
      finalReview: true,
      requests: '50',
      images: '5',
      openRouterPrice: '15',
    }),
    expected:
      'Starts work from the brief (checks approach first) · Requires final review · Uses your AI connections (50 req/day, 5 img/day, OpenRouter ≤ $15/1M)',
  })

  assert({
    given: 'an owner disabling initiative and shared AI connections while enabling automatic checkout rules',
    should: 'disclose on-request mode, automatic checkout, and separate AI connections',
    actual: activeDefaultsSummary({
      ...initial,
      suggest: false,
      shared: false,
      automaticPurchases: true,
    }),
    expected:
      'Starts on request · Auto-completes verified work · Automatic checkout rules on · Separate AI connections',
  })
})
