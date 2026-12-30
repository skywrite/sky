import { useEffect, useState } from 'react'
import type { ConnectionsData, SlackStatus } from '../settings/settingsConnections.tsx'

type Account = ConnectionsData['google']['accounts'][number]
export type BeeperAccountChoice = {
  id: string
  network: string
  identity?: string
  userId?: string
  sending?: boolean
  status: string
}
type BeeperStatus = {
  running: boolean
  connected: boolean
  expired?: boolean
  error?: string
  accounts: BeeperAccountChoice[]
}

// Check connections when the picker opens, or when a known reply is visible so its direct CTA can resolve.
export function useMessageConnections(
  menu: 'service' | 'target' | undefined,
  email: boolean,
  viaBeeper: boolean,
  prefetch = false,
) {
  const [accounts, setAccounts] = useState<Account[]>()
  const [beeper, setBeeper] = useState<BeeperAccountChoice[]>()
  const [beeperError, setBeeperError] = useState('')
  const [slack, setSlack] = useState<SlackStatus>()
  const [mailError, setMailError] = useState('')
  const [slackError, setSlackError] = useState('')
  const [reload, setReload] = useState(0)
  const open = !!menu
  const checkMail = menu === 'service' || ((menu === 'target' || prefetch) && email)
  const checkSlack = (menu === 'target' || prefetch) && !email && !viaBeeper
  const checkBeeper = menu === 'service' || (menu === 'target' && viaBeeper)

  useEffect(() => {
    if (!open) return
    const refresh = () => setReload((version) => version + 1)
    window.addEventListener('focus', refresh)
    return () => window.removeEventListener('focus', refresh)
  }, [open])
  useEffect(() => {
    if (!checkMail) return
    const controller = new AbortController()
    const { signal } = controller
    setMailError('')
    void fetch('/settings/_api/connections?accountsOnly=true', { signal })
      .then(async (response) => {
        if (!response.ok) throw new Error()
        const data: ConnectionsData = await response.json()
        if (signal.aborted) return
        setAccounts(data.google.accounts.filter((row) => row.sending !== undefined))
        setMailError(data.accessError ?? '')
      })
      .catch(() => {
        if (signal.aborted) return
        setAccounts(undefined)
        setMailError('Could not load email accounts.')
      })
    return () => controller.abort()
  }, [checkMail, reload])
  useEffect(() => {
    if (!checkSlack) return
    const controller = new AbortController()
    const { signal } = controller
    setSlackError('')
    void fetch('/settings/_api/connections/slack', { signal })
      .then(async (response) => {
        if (!response.ok) throw new Error()
        const status: SlackStatus = await response.json()
        if (!signal.aborted) setSlack(status)
      })
      .catch(() => {
        if (!signal.aborted) {
          setSlack(undefined)
          setSlackError('Could not check Slack.')
        }
      })
    return () => controller.abort()
  }, [checkSlack, reload])
  useEffect(() => {
    if (!checkBeeper) return
    const controller = new AbortController()
    const { signal } = controller
    setBeeperError('')
    void fetch('/settings/_api/connections/beeper?accountsOnly=true', { signal })
      .then(async (response) => {
        if (!response.ok) throw new Error()
        const data: BeeperStatus = await response.json()
        if (signal.aborted) return
        const error =
          !data.connected || data.expired
            ? 'Connect Beeper'
            : !data.running
              ? 'Open Beeper Desktop'
              : data.error
                ? 'Check Beeper'
                : !data.accounts.length
                  ? 'Add an account in Beeper'
                  : ''
        setBeeper(error ? [] : data.accounts)
        setBeeperError(error)
      })
      .catch(() => {
        if (signal.aborted) return
        setBeeper([])
        setBeeperError('Check Beeper')
      })
    return () => controller.abort()
  }, [checkBeeper, reload])
  return { accounts, slack, mailError, slackError, beeper, beeperError }
}
