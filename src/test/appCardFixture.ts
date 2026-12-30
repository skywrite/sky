import { join } from 'node:path'
import { createPrivacyApiClient, type PrivacyConnectionHost } from '#lib/money/providers.ts'
import { createMoneyStore } from '#lib/money/store.ts'

export const cardScope = { key: 'atlas', registration: 'atlas-v1' }
export const exampleCard = {
  focus: 'row:1',
  slug: 'counter',
  reference: 'attempt-1',
  currency: 'USD' as const,
  amountMinor: 2456,
  checkoutOrigin: 'https://shop.example.org',
}

export async function appCardFixture(root: string) {
  const issuer = {
    now: '2025-01-15T12:00:00Z',
    requests: [] as { type: string; spend_limit: number; spend_limit_duration: string; memo: string }[],
    closed: false,
    lost: false,
    charged: 0,
  }
  const client = createPrivacyApiClient(async (input, init) => {
    const url = new URL(String(input))
    if (init?.method === 'POST') {
      issuer.requests.push(JSON.parse(String(init.body)))
      if (issuer.lost) return new Response(null, { status: 503 })
    }
    if (init?.method === 'PATCH') issuer.closed = true
    if (url.pathname.endsWith('/transactions'))
      return Response.json({
        data: issuer.charged
          ? [{ token: 'sale', card_token: 'sample', result: 'APPROVED', status: 'SETTLED', amount: issuer.charged }]
          : [],
      })
    const card = {
      ...issuer.requests.at(-1),
      token: 'sample',
      state: issuer.closed ? 'CLOSED' : 'OPEN',
      last_four: '0000',
      pan: 'synthetic-number',
      cvv: 'synthetic-code',
      exp_month: '01',
      exp_year: '2035',
    }
    return Response.json(init?.method === 'GET' && url.pathname.endsWith('/cards') ? { data: [card] } : card)
  }, 'https://issuer.example.org')
  const privacy: PrivacyConnectionHost = {
    client,
    hasKey: async () => true,
    readKey: async () => 'dummy',
    status: async () => ({ connected: true, fundingSources: [] }),
    saveKey: async () => ({ ok: true, sources: [] }),
    removeKey: async () => {},
  }
  const money = createMoneyStore({ dataDir: join(root, 'money'), now: () => issuer.now, privacy })
  const [wallet] = await money.syncPrivacySources([])
  await money.saveAgentGrant(cardScope.key, { level: 'execute_review', walletId: wallet!.id, monthlyCapMinor: 4000 })
  return { money, issuer }
}
