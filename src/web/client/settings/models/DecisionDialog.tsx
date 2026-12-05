import { Button, Modal, Select } from '@mantine/core'
import { useState } from 'react'
import type { DecisionChoice, DecisionSettings } from '../settings.tsx'
import { refusalOf } from '../settingsBlocks.tsx'
import { connectionHref } from '../settingsRoutes.ts'
import { KeyStatus } from './KeyStatus.tsx'
import { ModelIcon } from './ModelIcon.tsx'

const PROVIDER_NAME: Record<DecisionSettings['provider'], string> = {
  typesafe: 'TypeSafe',
  subq: 'SubQ',
}

export function DecisionDialog({
  decisions,
  onClose,
  onSaved,
  reload,
}: {
  decisions?: DecisionSettings
  onClose: () => void
  onSaved?: (notice: string) => Promise<void>
  reload: () => Promise<void>
}) {
  const choices = decisions?.choices ?? []
  const currentProfile = decisions?.profile ?? choices[0]?.profile ?? ''
  const [selectedProfile, setSelectedProfile] = useState(currentProfile)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const selected: DecisionChoice | undefined =
    choices.find((choice) => choice.profile === selectedProfile) ??
    (decisions
      ? {
          profile: currentProfile,
          provider: decisions.provider,
          providerLabel: decisions.providerLabel,
          model: decisions.model,
          configured: decisions.configured,
        }
      : undefined)
  const changed = Boolean(decisions && choices.length > 1 && selected && selected.profile !== currentProfile)
  const providerName = selected ? PROVIDER_NAME[selected.provider] : 'TypeSafe'

  const save = async () => {
    if (!selected || !changed || busy) return
    setBusy(true)
    setError('')
    try {
      const failure = await refusalOf(
        await fetch('/settings/_api/set', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ key: 'ai.decisionRoles.default', value: selected.profile }),
        }).catch(() => null),
      )
      if (failure) setError(`Couldn’t save the background decision model. ${failure}`)
      else if (onSaved) await onSaved(`Background decisions now use ${selected.providerLabel}.`)
      else {
        await reload()
        onClose()
      }
    } finally {
      setBusy(false)
    }
  }

  return (
    <Modal
      opened
      centered
      title="Background decisions"
      onClose={() => !busy && onClose()}
      closeOnEscape={!busy}
      closeOnClickOutside={!busy}
    >
      {decisions && selected ? (
        <>
          <p className="sky-model-intro">
            Sky uses this model to classify messages, screen replies, and score their priority.
          </p>
          {choices.length > 1 && (
            <Select
              label="Decision preset"
              aria-label="Background decision preset"
              value={selected.profile}
              disabled={busy}
              allowDeselect={false}
              mb="sm"
              data={choices.map((choice) => ({
                value: choice.profile,
                label: `${choice.providerLabel} (${choice.model})`,
              }))}
              onChange={(value) => {
                if (value) {
                  setSelectedProfile(value)
                  setError('')
                }
              }}
            />
          )}
          <div className="sky-model-release">
            <strong>{selected.providerLabel}</strong>
            <div>
              <ModelIcon name="pin" /> {selected.model} · Pinned release
            </div>
            <p>
              Sky’s scoring thresholds were calibrated on each pinned release. Keeping it pinned makes the scores
              consistent.
            </p>
          </div>
          <section className="sky-model-access">
            <header>
              <h3>{providerName} API access</h3>
              <KeyStatus configured={selected.configured} />
            </header>
            <p>
              {selected.configured
                ? `Sky can use the saved ${providerName} key for decision requests.`
                : `Add a ${providerName} API key in Connections to enable background decisions.`}
            </p>
          </section>
          {error && (
            <p className="sky-set-warn" role="alert">
              {error}
            </p>
          )}
        </>
      ) : (
        <p className="sky-model-intro">Sky couldn’t load the decision model or its connection status.</p>
      )}
      <div className="sky-dialog-actions">
        <Button size="sm" disabled={busy} onClick={onClose}>
          {changed ? 'Cancel' : 'Done'}
        </Button>
        {decisions && selected ? (
          changed ? (
            <Button size="sm" variant="primary" loading={busy} onClick={() => void save()}>
              Save changes
            </Button>
          ) : (
            <Button
              size="sm"
              variant="primary"
              component="a"
              href={connectionHref(selected.provider)}
              target="_blank"
              rel="noopener"
              rightSection={<ModelIcon name="external" />}
            >
              {selected.configured ? 'Manage connection' : `Open ${providerName} connection`}
            </Button>
          )
        ) : (
          <Button size="sm" variant="primary" onClick={() => void reload()}>
            Reload settings
          </Button>
        )}
      </div>
    </Modal>
  )
}
