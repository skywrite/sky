import { Button, SegmentedControl } from '@mantine/core'
import { useEffect, useState } from 'react'
import type { SettingsData } from './settings.tsx'
import { Block, Row } from './settingsBlocks.tsx'
import { connectionHref } from './settingsRoutes.ts'

type Change = (key: string, value: string, next: (current: SettingsData) => SettingsData) => void

const ON_OFF = [
  { value: 'off', label: 'Off' },
  { value: 'on', label: 'On' },
]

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
        <SegmentedControl
          aria-label="Check spelling"
          value={proofread.spelling ? 'on' : 'off'}
          onChange={(next) => set('spelling', next === 'on')}
          data={ON_OFF}
        />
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
                <Button variant="subtle" size="compact-sm" onClick={() => navigate(connectionHref('cerebras'))}>
                  Add a Cerebras key
                </Button>
              </span>
            )}
          </>
        }
        last
      >
        <SegmentedControl
          aria-label="Check grammar"
          value={proofread.grammar ? 'on' : 'off'}
          onChange={(next) => set('grammar', next === 'on')}
          data={ON_OFF}
        />
      </Row>
    </Block>
  )
}
