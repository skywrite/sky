import { useEffect, useState } from 'react'
import { formatMoney } from '../money/format.ts'
import { moneyRequest, useHideAmounts } from '../money/request.ts'
import { moneyHref } from '../money/routes.ts'
import { inPlace } from '../shell/inPlace.ts'

interface ProjectMoneyData {
  projectName: string
  items: Array<{
    orderId: string
    product: string
    seller: string
    state: string
    allocatedMinor: number
    currency: string
    refundedMinor: number
    reserved: boolean
    href: string
  }>
}

/** Shows purchase costs & open commitments allocated to this project, with a link into Money. */
export function ProjectMoneySummary({
  projectName,
  navigate,
}: {
  projectName: string
  navigate: (to: string) => void
}) {
  const [data, setData] = useState<ProjectMoneyData | null>(null)
  const [hideAmounts] = useHideAmounts()

  useEffect(() => {
    let alive = true
    void moneyRequest<ProjectMoneyData>(`/project/${encodeURIComponent(projectName)}`)
      .then((res) => {
        if (alive) setData(res)
      })
      .catch(() => {})
    return () => {
      alive = false
    }
  }, [projectName])

  if (!data || data.items.length === 0) return null

  const totalByCurrency = new Map<string, number>()
  for (const item of data.items) {
    totalByCurrency.set(item.currency, (totalByCurrency.get(item.currency) ?? 0) + item.allocatedMinor)
  }

  return (
    <section
      style={{
        marginTop: 18,
        padding: '14px 16px',
        borderRadius: 14,
        border: '1px solid var(--sky-border-soft)',
        background: 'var(--sky-side)',
      }}
      aria-label="Allocated Money"
    >
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10 }}>
        <strong>
          Money ·{' '}
          {[...totalByCurrency.entries()]
            .map(([currency, minor]) => formatMoney({ currency, minor }, { hide: hideAmounts }))
            .join(' · ')}{' '}
          allocated
        </strong>
        <a
          href={moneyHref('activity')}
          onClick={(e) => inPlace(e, () => navigate(moneyHref('activity')))}
          style={{ fontSize: 14 }}
        >
          Open in Money →
        </a>
      </div>
      <ul
        style={{ listStyle: 'none', padding: 0, margin: '10px 0 0', display: 'flex', flexDirection: 'column', gap: 6 }}
      >
        {data.items.map((item) => (
          <li key={item.orderId} style={{ display: 'flex', justifyContent: 'space-between', fontSize: 14.5 }}>
            <a href={item.href} onClick={(e) => inPlace(e, () => navigate(item.href))}>
              {item.product} ({item.seller})
            </a>
            <span>
              {formatMoney({ currency: item.currency, minor: item.allocatedMinor }, { hide: hideAmounts })}
              {item.reserved ? ' · held' : ''}
            </span>
          </li>
        ))}
      </ul>
    </section>
  )
}
