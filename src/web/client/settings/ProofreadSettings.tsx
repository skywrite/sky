import { Button } from '@mantine/core'
import { useEffect, useState } from 'react'
import type { SettingsData } from './settings.tsx'
import { Block, OnOff, Row } from './settingsBlocks.tsx'
import { connectionHref } from './settingsRoutes.ts'

type Change = (key: string, value: string, next: (current: SettingsData) => SettingsData) => void

/**
 * Spelling and grammar for every text input: two switches, each saying where the check runs. Grammar needs a
 * Cerebras key; without one the switch stays, and the row says what to add and where.
 */
export function ProofreadSettings({
  proofread,
  change,
  navigate,
}: {
  proofread: { spelling: boolean; grammar: boolean }
  change: Change
  navigate: (path: string) => void
}) {
  /** Whether a Cerebras key is saved: null until the service has said. */
  const [hasKey, setHasKey] = useState<boolean | null>(null)
  useEffect(() => {
    let current = true
    fetch('/settings/_api/keys/cerebras')
      .then((response) => (response.ok ? (response.json() as Promise<{ source: string | null }>) : null))
      .then((status) => {
        if (current && status) setHasKey(status.source !== null)
      })
      .catch(() => {})
    return () => {
      current = false
    }
  }, [])

  const set = (key: 'spelling' | 'grammar', on: boolean) =>
    change(`proofread.${key}`, String(on), (data) => ({ ...data, proofread: { ...proofread, [key]: on } }))

  return (
    <Block>
      <Row
        label="Check spelling"
        sub="Misspelled words get a red dotted line in every text input. Click one to pick a fix. The check runs on this Mac. When this is off, your browser’s own spell check takes over."
      >
        <OnOff label="Check spelling" value={proofread.spelling} onChange={(on) => set('spelling', on)} />
      </Row>
      <Row
        label="Check grammar"
        sub={
          <>
            Grammar slips get a blue dotted line a moment after you stop typing. The paragraph you are writing is sent
            to Cerebras to be checked. If Cerebras is down or slow, the check is skipped.
            {proofread.grammar && hasKey === false && (
              <span className="sky-proofread-needs-key" role="status">
                {' '}
                Grammar is on, but there is no Cerebras key yet, so nothing is checked.{' '}
                <Button variant="primary-quiet" size="compact-sm" onClick={() => navigate(connectionHref('cerebras'))}>
                  Add a Cerebras key
                </Button>
              </span>
            )}
          </>
        }
        last
      >
        <OnOff label="Check grammar" value={proofread.grammar} onChange={(on) => set('grammar', on)} />
      </Row>
    </Block>
  )
}
