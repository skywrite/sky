import { Button, NumberInput, SegmentedControl } from '@mantine/core'
import { useEffect, useState } from 'react'
import { saveSetting, type SettingsData } from './settings.tsx'
import { Block, Row, plural } from './settingsBlocks.tsx'

type Change = (key: string, value: string, next: (current: SettingsData) => SettingsData) => void

export function RemindersSettings({
  reminders,
  change,
  navigate,
}: {
  reminders: { autoRollover: boolean; expireDays: number }
  change: Change
  navigate?: (path: string) => void
}) {
  const [value, setValue] = useState<number | string>(reminders.expireDays)
  const [saved, setSaved] = useState(reminders.expireDays)
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState<string | null>(null)

  useEffect(() => {
    setValue(reminders.expireDays)
    setSaved(reminders.expireDays)
  }, [reminders.expireDays])

  const expiryDescription = !reminders.autoRollover
    ? 'Automatic expiry is off. Turn on automatic rollover to set when reminders expire.'
    : saved === 0
      ? 'Automatic expiry is off for all reminders. Save a value above 0 to turn it on.'
      : `Sky expunges untouched reminders roughly ${plural(saved, 'day')} after they are added via an hourly system automation, only while you are active on today's day and at least 6 hours after your day begins. Reminders dropping within 24 hours rise to the top of Reminders with a countdown. Recurring reminders still clear at the next day start. Set 0 to turn off expiry.`

  return (
    <Block>
      <Row
        label="Roll over automatically"
        sub="When a new day starts, Sky brings unfinished reminders forward from recent days that are still open, keeping one copy of each. Turn this off to move reminders in Day Review."
      >
        <SegmentedControl
          aria-label="Roll over reminders automatically"
          value={reminders.autoRollover ? 'on' : 'off'}
          onChange={(next) => {
            const autoRollover = next === 'on'
            change('reminders.autoRollover', String(autoRollover), (current) => ({
              ...current,
              reminders: { ...(current.reminders ?? reminders), autoRollover },
            }))
          }}
          data={[
            { value: 'off', label: 'Off' },
            { value: 'on', label: 'On' },
          ]}
        />
      </Row>
      <Row label="When reminders expire" sub={expiryDescription} last>
        <div style={{ display: 'flex', gap: 12, alignItems: 'end', flexWrap: 'wrap' }}>
          <NumberInput
            label="Days until expiry"
            value={value}
            onChange={(next) => {
              setValue(next)
              setNote(null)
            }}
            min={0}
            max={365}
            step={1}
            allowDecimal={false}
            disabled={!reminders.autoRollover}
            style={{ width: 125 }}
          />
          <Button
            aria-label="Save reminder settings"
            variant="secondary"
            loading={busy}
            disabled={!reminders.autoRollover || value === '' || Number(value) === saved}
            onClick={async () => {
              setBusy(true)
              const error = await saveSetting('reminders.expireDays', String(value))
              setNote(error ?? 'Saved')
              if (!error) setSaved(Number(value))
              setBusy(false)
            }}
          >
            Save
          </Button>
          {note && <span role="status">{note}</span>}
          {navigate && reminders.autoRollover && saved > 0 && (
            <Button variant="subtle" size="sm" onClick={() => navigate('/automations/reminder-expunge')}>
              View automation
            </Button>
          )}
        </div>
      </Row>
    </Block>
  )
}
