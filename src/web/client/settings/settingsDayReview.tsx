import { Button, NumberInput, SegmentedControl } from '@mantine/core'
import { useEffect, useState } from 'react'
import { saveSetting, type SettingsData } from './settings.tsx'
import { Block, Row } from './settingsBlocks.tsx'

type Change = (key: string, value: string, next: (current: SettingsData) => SettingsData) => void

export interface DayReviewSettingsValue {
  idleHours: number
  autoRefreshSummaries?: boolean
  autoCloseDays?: boolean
  autoCloseAfterDays?: number
  meetingExpireDays?: number
  multiDayCatchUp?: boolean
}

const DEFAULTS: Required<DayReviewSettingsValue> = {
  idleHours: 5,
  autoRefreshSummaries: false,
  autoCloseDays: false,
  autoCloseAfterDays: 2,
  meetingExpireDays: 0,
  multiDayCatchUp: false,
}

export function DayReviewSettings({ dayReview, change }: { dayReview?: DayReviewSettingsValue; change: Change }) {
  const effective: Required<DayReviewSettingsValue> = { ...DEFAULTS, ...dayReview }

  const [value, setValue] = useState<number | string>(effective.idleHours)
  const [saved, setSaved] = useState(effective.idleHours)
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState<string | null>(null)

  const [meetingDays, setMeetingDays] = useState<number | string>(
    effective.meetingExpireDays > 0 ? effective.meetingExpireDays : 7,
  )
  const [savedMeetingDays, setSavedMeetingDays] = useState(effective.meetingExpireDays)
  const [meetingBusy, setMeetingBusy] = useState(false)
  const [meetingNote, setMeetingNote] = useState<string | null>(null)

  const [closeAfterDays, setCloseAfterDays] = useState<number | string>(effective.autoCloseAfterDays)
  const [savedCloseAfterDays, setSavedCloseAfterDays] = useState(effective.autoCloseAfterDays)
  const [closeAfterBusy, setCloseAfterBusy] = useState(false)
  const [closeAfterNote, setCloseAfterNote] = useState<string | null>(null)

  useEffect(() => {
    setValue(effective.idleHours)
    setSaved(effective.idleHours)
  }, [effective.idleHours])

  useEffect(() => {
    setSavedMeetingDays(effective.meetingExpireDays)
    if (effective.meetingExpireDays > 0) setMeetingDays(effective.meetingExpireDays)
  }, [effective.meetingExpireDays])

  useEffect(() => {
    setCloseAfterDays(effective.autoCloseAfterDays)
    setSavedCloseAfterDays(effective.autoCloseAfterDays)
  }, [effective.autoCloseAfterDays])

  const patchReview = (patch: Partial<Required<DayReviewSettingsValue>>) => (current: SettingsData) => ({
    ...current,
    dayReview: { ...DEFAULTS, ...current.dayReview, ...patch },
  })

  const meetingExpiryEnabled = effective.meetingExpireDays > 0

  return (
    <>
      <Block head="Day review">
        <Row
          label="Start the day after time away"
          sub="Once the calendar has moved past your notebook day and these idle hours have elapsed, Sky starts the new day. Day Review opens when you return. Set 0 to turn off both."
          last
        >
          <div style={{ display: 'flex', gap: 12, alignItems: 'end', flexWrap: 'wrap' }}>
            <NumberInput
              label="Idle hours"
              value={value}
              onChange={setValue}
              min={0}
              max={24}
              step={0.5}
              decimalScale={2}
              style={{ width: 125 }}
            />
            <Button
              aria-label="Save day review settings"
              variant="secondary"
              loading={busy}
              disabled={value === '' || Number(value) === saved}
              onClick={async () => {
                setBusy(true)
                const error = await saveSetting('dayReview.idleHours', String(value))
                setNote(error ?? 'Saved')
                if (!error) setSaved(Number(value))
                setBusy(false)
              }}
            >
              Save
            </Button>
            {note && <span role="status">{note}</span>}
          </div>
        </Row>
        <p className="sky-set-help">
          Uses keyboard and mouse activity on the Mac running Sky. You can always reopen a review from its day page.
        </p>
      </Block>

      <Block
        head="Catch-up & closed days"
        note="Optional recovery tools for travel and busy weeks. All off by default."
      >
        <Row
          label="Multi-day Catch-Up"
          sub="When two or more past days are unreviewed, offer a single Catch-Up screen with a multi-day Streaks & Tracking grid, combined unfiled meetings, and one Close all button."
        >
          <SegmentedControl
            aria-label="Multi-day Catch-Up"
            value={effective.multiDayCatchUp ? 'on' : 'off'}
            onChange={(next) => {
              const multiDayCatchUp = next === 'on'
              change('dayReview.multiDayCatchUp', String(multiDayCatchUp), patchReview({ multiDayCatchUp }))
            }}
            data={[
              { value: 'off', label: 'Off' },
              { value: 'on', label: 'On' },
            ]}
          />
        </Row>

        <Row
          label="Expire unfiled meetings"
          sub="Stop surfacing unfiled calendar meetings and inline notes older than this many days in Day Review and Catch-Up. Older meetings are treated as closed."
        >
          <div style={{ display: 'flex', gap: 12, alignItems: 'end', flexWrap: 'wrap' }}>
            <SegmentedControl
              aria-label="Expire unfiled meetings"
              value={meetingExpiryEnabled ? 'on' : 'off'}
              onChange={(next) => {
                const days = next === 'on' ? Math.max(1, Number(meetingDays) || 7) : 0
                setMeetingNote(null)
                change('dayReview.meetingExpireDays', String(days), patchReview({ meetingExpireDays: days }))
              }}
              data={[
                { value: 'off', label: 'Off' },
                { value: 'on', label: 'On' },
              ]}
            />
            {meetingExpiryEnabled && (
              <>
                <NumberInput
                  label="Days"
                  aria-label="Unfiled meeting expiry days"
                  value={meetingDays}
                  onChange={setMeetingDays}
                  min={1}
                  max={365}
                  step={1}
                  allowDecimal={false}
                  style={{ width: 96 }}
                />
                <Button
                  aria-label="Save meeting expiry days"
                  variant="secondary"
                  loading={meetingBusy}
                  disabled={meetingDays === '' || Number(meetingDays) === savedMeetingDays || Number(meetingDays) < 1}
                  onClick={async () => {
                    setMeetingBusy(true)
                    const error = await saveSetting('dayReview.meetingExpireDays', String(meetingDays))
                    setMeetingNote(error ?? 'Saved')
                    if (!error) setSavedMeetingDays(Number(meetingDays))
                    setMeetingBusy(false)
                  }}
                >
                  Save
                </Button>
                {meetingNote && <span role="status">{meetingNote}</span>}
              </>
            )}
          </div>
        </Row>

        <Row
          label="Refreshable closed days"
          sub="Allow late streak, tracking, and task edits on summarized days, and refresh summary.md when late meeting transcripts or edits arrive."
        >
          <SegmentedControl
            aria-label="Refreshable closed days"
            value={effective.autoRefreshSummaries ? 'on' : 'off'}
            onChange={(next) => {
              const autoRefreshSummaries = next === 'on'
              change(
                'dayReview.autoRefreshSummaries',
                String(autoRefreshSummaries),
                patchReview({ autoRefreshSummaries }),
              )
            }}
            data={[
              { value: 'off', label: 'Off' },
              { value: 'on', label: 'On' },
            ]}
          />
        </Row>

        <Row
          label="Auto-close untouched days"
          sub="Automatically backfill recaps and generate summary.md for untouched past days older than this many days."
          last
        >
          <div style={{ display: 'flex', gap: 12, alignItems: 'end', flexWrap: 'wrap' }}>
            <SegmentedControl
              aria-label="Auto-close untouched days"
              value={effective.autoCloseDays ? 'on' : 'off'}
              onChange={(next) => {
                const autoCloseDays = next === 'on'
                setCloseAfterNote(null)
                change('dayReview.autoCloseDays', String(autoCloseDays), patchReview({ autoCloseDays }))
              }}
              data={[
                { value: 'off', label: 'Off' },
                { value: 'on', label: 'On' },
              ]}
            />
            {effective.autoCloseDays && (
              <>
                <NumberInput
                  label="After days"
                  aria-label="Auto-close after days"
                  value={closeAfterDays}
                  onChange={setCloseAfterDays}
                  min={1}
                  max={30}
                  step={1}
                  allowDecimal={false}
                  style={{ width: 104 }}
                />
                <Button
                  aria-label="Save auto-close days"
                  variant="secondary"
                  loading={closeAfterBusy}
                  disabled={
                    closeAfterDays === '' ||
                    Number(closeAfterDays) === savedCloseAfterDays ||
                    Number(closeAfterDays) < 1
                  }
                  onClick={async () => {
                    setCloseAfterBusy(true)
                    const error = await saveSetting('dayReview.autoCloseAfterDays', String(closeAfterDays))
                    setCloseAfterNote(error ?? 'Saved')
                    if (!error) setSavedCloseAfterDays(Number(closeAfterDays))
                    setCloseAfterBusy(false)
                  }}
                >
                  Save
                </Button>
                {closeAfterNote && <span role="status">{closeAfterNote}</span>}
              </>
            )}
          </div>
        </Row>
      </Block>
    </>
  )
}
