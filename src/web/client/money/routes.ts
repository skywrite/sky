/**
 * URL routing for Money (3 clean tabs + detail routes):
 * - `/money` — Activity (approvals & purchases)
 * - `/money/purchases/<id>` — Purchase receipt & recovery detail
 * - `/money/methods` — Payment Methods & Shipping Addresses
 * - `/money/agents` and `/money/agents/<key>` — Agent Spending & Rules
 */

export const MONEY_HREF = '/money'

export type MoneyTab = 'activity' | 'methods' | 'agents'
export type MoneySection = MoneyTab | 'purchases'

export type MoneyRoute =
  | { section: 'activity'; id: null }
  | { section: 'purchases'; id: string }
  | { section: 'methods'; id: null }
  | { section: 'agents'; id: string | null }

export const MONEY_TABS: ReadonlyArray<{ id: MoneyTab; label: string; href: string }> = [
  { id: 'activity', label: 'Activity', href: MONEY_HREF },
  { id: 'methods', label: 'Payment & Shipping', href: `${MONEY_HREF}/methods` },
  { id: 'agents', label: 'Agents', href: `${MONEY_HREF}/agents` },
]

export const MONEY_SECTION_TITLES: Record<MoneySection, string> = {
  activity: 'Money',
  purchases: 'Purchase',
  methods: 'Payment & Shipping',
  agents: 'Agents',
}

function decode(segment: string | undefined): string | null {
  if (!segment) return null
  try {
    return decodeURIComponent(segment)
  } catch {
    return null
  }
}

/** Normalize retired URLs so old bookmarks still land on the right place. */
export function normalizeMoneyPath(pathname: string): string | null {
  if (pathname !== MONEY_HREF && !pathname.startsWith(`${MONEY_HREF}/`)) return null
  const rest = pathname.slice(MONEY_HREF.length).replace(/^\/+|\/+$/g, '')
  if (!rest) return null
  const [first, second] = rest.split('/')
  if (first === 'wallets' || first === 'profiles') return `${MONEY_HREF}/methods`
  if (first === 'purchases' && !second) return MONEY_HREF
  if (first === 'sales' || first === 'payments' || first === 'commitments' || first === 'things') return MONEY_HREF
  return null
}

export function moneyRouteOf(pathname: string): MoneyRoute | null {
  if (pathname !== MONEY_HREF && !pathname.startsWith(`${MONEY_HREF}/`)) return null
  const rest = pathname.slice(MONEY_HREF.length).replace(/^\/+|\/+$/g, '')
  if (!rest) return { section: 'activity', id: null }
  const segments = rest.split('/')
  const first = decode(segments[0])
  if (!first || first === '_api') return null
  const second = decode(segments[1])
  if (second === '_api') return null
  switch (first) {
    case 'purchases':
      return second ? { section: 'purchases', id: second } : { section: 'activity', id: null }
    case 'methods':
    case 'profiles':
    case 'wallets':
      return { section: 'methods', id: null }
    case 'agents':
      return { section: 'agents', id: second }
    default:
      return { section: 'activity', id: null }
  }
}

export function moneyHref(section: MoneySection = 'activity', id?: string | null): string {
  if (section === 'activity') return MONEY_HREF
  if (section === 'purchases') return id ? `${MONEY_HREF}/purchases/${encodeURIComponent(id)}` : MONEY_HREF
  if (section === 'methods') return `${MONEY_HREF}/methods`
  const base = `${MONEY_HREF}/${section}`
  return id ? `${base}/${encodeURIComponent(id)}` : base
}
