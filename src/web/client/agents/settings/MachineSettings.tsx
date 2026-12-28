import { Button, Group, NumberInput } from '@mantine/core'
import { useState } from 'react'
import {
  budgetDefaults,
  budgetFields,
  plans,
  planSchema,
  sameMachine,
  type AgentPlan,
  type BudgetKey,
  type MachineSample,
  type Resources,
} from '#lib/agents/resources.ts'
import type { SoftwareReport } from '#lib/agents/software/policy.ts'
import type { AgentSummary } from '#lib/agents/types.ts'
import { restartBlock, vmRunning } from '../lifecycle.ts'
import { request } from '../request.ts'

type PresetKey = keyof typeof plans
type PresetChoice = PresetKey | 'Custom'

interface Draft {
  custom: boolean
  cpus: string | number
  memoryGiB: string | number
  storage: string | number
  overlay: string | number
  minutes: string | number
  missions: string | number
  budgets: Partial<Record<BudgetKey, string | number>>
}

const PRESET_KEYS = Object.keys(plans) as PresetKey[]

function machinePresetOf(machine: Resources): PresetChoice {
  return (
    (Object.entries(plans).find(([, candidate]) => sameMachine(candidate.machine, machine))?.[0] as
      | PresetKey
      | undefined) ?? 'Custom'
  )
}

function draftFrom(plan: AgentPlan): Draft {
  return {
    custom: machinePresetOf(plan.machine) === 'Custom',
    cpus: plan.machine.cpus,
    memoryGiB: plan.machine.memory / 1024,
    storage: plan.machine.storage,
    overlay: plan.machine.overlay,
    minutes: plan.work.minutes,
    missions: plan.work.missions,
    budgets: Object.fromEntries(budgetFields.map(({ key }) => [key, plan.work[key]])),
  }
}

export function MachineSettings({
  agent,
  ready,
  pending,
  busy,
  onRestart,
  usage,
  usageFailed,
  reloadUsage,
  software,
  notebook,
  refresh,
  onToast,
}: {
  agent: AgentSummary
  ready: boolean
  pending: boolean
  busy: boolean
  onRestart: () => void
  usage?: MachineSample
  usageFailed: boolean
  reloadUsage: () => void
  software?: SoftwareReport
  notebook?: string
  refresh: () => void
  onToast: (message: string) => void
}) {
  const saved: AgentPlan = agent.plan ?? { ...plans.Standard, machine: agent.actual ?? plans.Standard.machine }
  const [draft, setDraft] = useState<Draft | null>(null)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')

  const values = draft ?? draftFrom(saved)
  const minStorage = agent.actual?.storage ?? 24
  const minOverlay = agent.actual?.overlay ?? 8

  const cpusError =
    typeof values.cpus !== 'number' || !Number.isInteger(values.cpus) || values.cpus < 1 || values.cpus > 32
      ? 'Enter a whole number between 1 and 32.'
      : undefined
  const memoryMiB = typeof values.memoryGiB === 'number' ? Math.round(values.memoryGiB * 1024) : Number.NaN
  const memoryError =
    typeof values.memoryGiB !== 'number' || memoryMiB < 1024 || memoryMiB > 131072
      ? 'Enter memory between 1 and 128 GiB.'
      : undefined
  const storageError =
    typeof values.storage !== 'number' ||
    !Number.isInteger(values.storage) ||
    values.storage < minStorage ||
    values.storage > 1024
      ? `Enter a whole number between ${minStorage} and 1,024 GiB.`
      : undefined
  const overlayError =
    typeof values.overlay !== 'number' ||
    !Number.isInteger(values.overlay) ||
    values.overlay < minOverlay ||
    values.overlay > 512
      ? `Enter a whole number between ${minOverlay} and 512 GiB.`
      : undefined
  const minutesError =
    typeof values.minutes !== 'number' ||
    !Number.isInteger(values.minutes) ||
    values.minutes < 1 ||
    values.minutes > 240
      ? 'Enter a whole number between 1 and 240.'
      : undefined
  const missionsError =
    typeof values.missions !== 'number' ||
    !Number.isInteger(values.missions) ||
    values.missions < 1 ||
    values.missions > 32
      ? 'Enter a whole number between 1 and 32.'
      : undefined

  const invalid = Boolean(cpusError || memoryError || storageError || overlayError || minutesError || missionsError)

  const candidatePlan: AgentPlan | null = invalid
    ? null
    : {
        machine: {
          cpus: Number(values.cpus),
          memory: memoryMiB,
          storage: Number(values.storage),
          overlay: Number(values.overlay),
        },
        work: {
          minutes: Number(values.minutes),
          missions: Number(values.missions),
          ...Object.fromEntries(
            budgetFields
              .filter(({ key }) => values.budgets[key] !== undefined)
              .map(({ key }) => [key, Number(values.budgets[key])]),
          ),
        },
      }

  const parsedCandidate = candidatePlan ? planSchema.safeParse(candidatePlan) : null
  const dirty =
    draft !== null &&
    (!candidatePlan ||
      !sameMachine(candidatePlan.machine, saved.machine) ||
      candidatePlan.work.minutes !== saved.work.minutes ||
      candidatePlan.work.missions !== saved.work.missions ||
      budgetFields.some(({ key }) => candidatePlan.work[key] !== saved.work[key]))

  const selectedPreset: PresetChoice = values.custom
    ? 'Custom'
    : candidatePlan
      ? machinePresetOf(candidatePlan.machine)
      : 'Custom'

  const machinePendingRestart = Boolean(agent.actual && !sameMachine(saved.machine, agent.actual))
  const locked = saving || busy || pending
  const restartBlocked = restartBlock(agent, software?.running) || (dirty ? 'Save your changes before restarting.' : '')
  const memoryGiB = (agent.actual ?? saved.machine).memory / 1024
  const cpuPct = usage?.cpu !== undefined ? Math.min(100, Math.max(0, Math.round(usage.cpu))) : undefined
  const ramUsedGiB = usage?.usedMiB !== undefined ? usage.usedMiB / 1024 : undefined
  const ramPct = ramUsedGiB !== undefined ? Math.min(100, Math.round((ramUsedGiB / Math.max(1, memoryGiB)) * 100)) : 0
  const diskPct =
    usage?.diskUsedGiB !== undefined && usage.diskTotalGiB
      ? Math.min(100, Math.round((usage.diskUsedGiB / usage.diskTotalGiB) * 100))
      : 0

  function patch(update: Partial<Draft>) {
    setError('')
    setDraft((current) => ({ ...(current ?? draftFrom(saved)), ...update }))
  }

  function selectPreset(choice: PresetChoice) {
    setError('')
    if (choice === 'Custom') {
      patch({ custom: true })
      return
    }
    const preset = plans[choice]
    setDraft({
      custom: false,
      cpus: preset.machine.cpus,
      memoryGiB: preset.machine.memory / 1024,
      storage: Math.max(preset.machine.storage, agent.actual?.storage ?? 0),
      overlay: Math.max(preset.machine.overlay, agent.actual?.overlay ?? 0),
      minutes: preset.work.minutes,
      missions: preset.work.missions,
      budgets: values.budgets,
    })
  }

  async function save() {
    if (!parsedCandidate?.success || locked || !dirty) return
    setSaving(true)
    setError('')
    try {
      const { pending: syncPending } = await request<{ pending: boolean }>('/' + agent.key + '/profile', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          action: 'resources',
          registration: agent.registration,
          revision: agent.revision ?? 0,
          plan: parsedCandidate.data,
        }),
      })
      setDraft(null)
      refresh()
      onToast(
        vmRunning(agent) && agent.actual && !sameMachine(parsedCandidate.data.machine, agent.actual)
          ? 'Saved. Restart the agent to apply the new machine size.'
          : syncPending
            ? 'Saved. The agent will use these limits on the next start.'
            : 'Saved. New work limits apply on the next attempt.',
      )
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not save machine settings.')
    } finally {
      setSaving(false)
    }
  }

  const localUrl = 'http://127.0.0.1:' + agent.port + '/'

  return (
    <section className="sky-as-pane" aria-label="Machine & Work Limits">
      <div className="sky-as-pane-head">
        <div>
          <h2>Machine &amp; Work Limits</h2>
          <p>
            Configure {agent.name}’s virtual machine resources and per-attempt work budgets. Saving leaves current work
            running.
          </p>
        </div>
      </div>

      {ready &&
        (usageFailed ? (
          <div className="sky-as-banner" data-kind="stopped">
            <div className="sky-as-banner-copy">
              <strong>Live usage unavailable</strong>
              <p>Usage is unavailable right now. Sky will check again in 10 seconds.</p>
            </div>
            <Button size="sm" onClick={reloadUsage}>
              Retry
            </Button>
          </div>
        ) : (
          usage && (
            <div className="sky-as-usage-strip" aria-label="Live usage" aria-live="polite" style={{ marginBottom: 0 }}>
              <div>
                <div className="sky-as-usage-top">
                  <span>CPU</span>
                  <strong>{cpuPct !== undefined ? `${cpuPct}% CPU` : 'Unavailable'}</strong>
                </div>
                <div className="sky-as-bar">
                  <div className="sky-as-bar-fill" style={{ width: `${cpuPct ?? 0}%` }} />
                </div>
              </div>
              <div>
                <div className="sky-as-usage-top">
                  <span>Memory</span>
                  <strong>
                    {ramUsedGiB !== undefined ? `${ramUsedGiB.toFixed(1)} / ${memoryGiB} GiB` : 'Unavailable'}
                  </strong>
                </div>
                <div className="sky-as-bar">
                  <div className="sky-as-bar-fill" style={{ width: `${ramPct}%` }} />
                </div>
              </div>
              <div>
                <div className="sky-as-usage-top">
                  <span>Linux disk</span>
                  <strong>
                    {usage.diskUsedGiB !== undefined
                      ? `${usage.diskUsedGiB.toFixed(1)} / ${usage.diskTotalGiB?.toFixed(1) ?? '?'} GiB`
                      : 'Unavailable'}
                  </strong>
                </div>
                <div className="sky-as-bar">
                  <div className="sky-as-bar-fill" style={{ width: `${diskPct}%` }} />
                </div>
              </div>
            </div>
          )
        ))}

      <div className="sky-as-block">
        <div className="sky-as-block-head">
          <Group gap="sm">
            <span>Machine Size</span>
            {machinePendingRestart && (
              <span className="sky-as-chip" data-tone="amber">
                Applies on next start
              </span>
            )}
          </Group>
          {vmRunning(agent) && (
            <Button
              size="sm"
              variant={machinePendingRestart || agent.unresponsive ? 'primary' : 'secondary'}
              disabled={locked || !!restartBlocked}
              onClick={onRestart}
            >
              Restart agent
            </Button>
          )}
        </div>
        <div className="sky-as-block-pad">
          {(pending || agent.status === 'failed') && (
            <p className="sky-as-block-note" role={pending ? 'status' : 'alert'}>
              {agent.message}
            </p>
          )}
          {vmRunning(agent) && (restartBlocked || machinePendingRestart) && (
            <p className="sky-as-block-note">
              {restartBlocked || 'Restart after current work finishes to apply the saved size.'}
            </p>
          )}
          <div className="sky-as-preset-grid" role="group" aria-label="Machine preset">
            {PRESET_KEYS.map((name) => {
              const preset = plans[name]
              const storage = Math.max(preset.machine.storage, agent.actual?.storage ?? 0)
              return (
                <button
                  key={name}
                  type="button"
                  className="sky-as-preset-card"
                  aria-pressed={selectedPreset === name}
                  disabled={locked}
                  onClick={() => selectPreset(name)}
                >
                  <strong>{name}</strong>
                  <span>
                    {preset.machine.cpus} vCPUs · {preset.machine.memory / 1024} GiB RAM
                  </span>
                  <span>
                    {storage} GiB disk · {preset.work.minutes} min
                  </span>
                </button>
              )
            })}
            <button
              type="button"
              className="sky-as-preset-card"
              aria-pressed={selectedPreset === 'Custom'}
              disabled={locked}
              onClick={() => selectPreset('Custom')}
            >
              <strong>Custom</strong>
              <span>Set vCPUs &amp; RAM</span>
              <span>Custom disk sizes</span>
            </button>
          </div>

          {selectedPreset === 'Custom' ? (
            <div className="sky-as-grid-2" style={{ marginBottom: 14 }}>
              <NumberInput
                label="Virtual CPUs"
                min={1}
                max={32}
                allowDecimal={false}
                value={values.cpus}
                error={cpusError}
                disabled={locked}
                onChange={(value) => patch({ custom: true, cpus: value })}
              />
              <NumberInput
                label="Memory (GiB)"
                min={1}
                max={128}
                decimalScale={2}
                value={values.memoryGiB}
                error={memoryError}
                disabled={locked}
                onChange={(value) => patch({ custom: true, memoryGiB: value })}
              />
              <NumberInput
                label="Storage (GiB)"
                min={minStorage}
                max={1024}
                allowDecimal={false}
                value={values.storage}
                error={storageError}
                disabled={locked}
                onChange={(value) => patch({ custom: true, storage: value })}
              />
              <NumberInput
                label="Overlay (GiB)"
                min={minOverlay}
                max={512}
                allowDecimal={false}
                value={values.overlay}
                error={overlayError}
                disabled={locked}
                onChange={(value) => patch({ custom: true, overlay: value })}
              />
            </div>
          ) : (
            <p className="sky-as-block-note" style={{ marginBottom: 8 }}>
              <strong>{selectedPreset}</strong> · {values.cpus} vCPUs · {values.memoryGiB} GiB RAM · {values.storage}{' '}
              GiB storage · {values.overlay} GiB overlay
            </p>
          )}
          <p className="sky-as-block-note" style={{ marginBottom: 0 }}>
            Storage holds container data. The overlay holds Linux changes, including repository copies and builds. Both
            disks can only grow.
          </p>
        </div>
      </div>

      <div className="sky-as-block">
        <div className="sky-as-block-head">Work Budgets</div>
        <div className="sky-as-block-pad">
          <div className="sky-as-grid-2" style={{ marginBottom: 12 }}>
            <NumberInput
              label="Minutes per attempt"
              description="1 – 240 min"
              min={1}
              max={240}
              allowDecimal={false}
              value={values.minutes}
              error={minutesError}
              disabled={locked}
              onChange={(value) => patch({ minutes: value })}
            />
            <NumberInput
              label="Terminal missions per attempt"
              description="1 – 32 terminal missions"
              min={1}
              max={32}
              allowDecimal={false}
              value={values.missions}
              error={missionsError}
              disabled={locked}
              onChange={(value) => patch({ missions: value })}
            />
            {budgetFields.map(({ key, label, max }) => (
              <NumberInput
                key={key}
                label={label}
                description={`1 – ${max}`}
                min={1}
                max={max}
                allowDecimal={false}
                placeholder={budgetDefaults[key] === undefined ? 'Unlimited' : undefined}
                value={values.budgets[key] ?? budgetDefaults[key] ?? ''}
                disabled={locked}
                error={
                  parsedCandidate?.success === false &&
                  parsedCandidate.error.issues.some((issue) => issue.path[1] === key)
                    ? `Enter a whole number between 1 and ${max}.`
                    : undefined
                }
                onChange={(value) => patch({ budgets: { ...values.budgets, [key]: value === '' ? undefined : value } })}
              />
            ))}
          </div>
          <p className="sky-as-block-note" style={{ marginBottom: 0 }}>
            The agent saves progress between attempts. Leave daily limits blank for unlimited use. Model and spending
            limits still apply.
          </p>
        </div>
      </div>

      <div className="sky-as-block">
        <div className="sky-as-block-head">Private Workspace</div>
        <div className="sky-as-block-pad">
          <div className="sky-as-set-row">
            <div className="sky-as-set-txt">
              <div className="sky-as-set-label">{notebook ? 'Local address' : 'Host address'}</div>
              <div className="sky-as-set-sub">
                {notebook
                  ? 'Sky runs in a separate VM with its own notebook and browser profile.'
                  : 'Open this address on the Sky host computer.'}
              </div>
            </div>
            <div className="sky-as-set-ctl">
              {ready && notebook ? (
                <a className="sky-as-ext-link" href={localUrl} target="_blank" rel="noopener noreferrer">
                  {localUrl} ↗
                </a>
              ) : (
                <code className="sky-as-code">{localUrl}</code>
              )}
            </div>
          </div>
          {software?.inventory && (
            <div className="sky-as-set-row">
              <div className="sky-as-set-txt">
                <div className="sky-as-set-label">Runtime</div>
                <div className="sky-as-set-sub">
                  {(software.inventory.freeKiB / 1048576).toFixed(1)} GiB free in Linux filesystem.
                </div>
              </div>
              <div className="sky-as-set-ctl">
                <code className="sky-as-code">Linux {software.inventory.kernel}</code>
                {software.versions && <code className="sky-as-code">SmolVM {software.versions.smolvm}</code>}
              </div>
            </div>
          )}
          {ready && agent.browserSetup === 'installing' && (
            <div className="sky-as-set-row">
              <div className="sky-as-set-txt">
                <div className="sky-as-set-label">Browser setup</div>
                <div className="sky-as-set-sub" role="status">
                  Chat is available while Chromium installs.
                </div>
              </div>
            </div>
          )}
          {ready && agent.browserSetup === 'failed' && (
            <div className="sky-as-set-row">
              <div className="sky-as-set-txt">
                <div className="sky-as-set-label">Browser setup</div>
                <div className="sky-as-set-sub" role="alert">
                  Chromium setup didn’t finish for {agent.name}. Chat is still available. Restart the agent to retry
                  browser setup.
                </div>
              </div>
            </div>
          )}
        </div>
      </div>

      {error && <p role="alert">{error}</p>}

      <div className="sky-as-savebar">
        <span className="sky-as-savebar-status" data-dirty={dirty || undefined}>
          {dirty ? 'Unsaved machine or work limit changes' : pending ? agent.message : 'Machine settings saved.'}
        </span>
        <Button
          variant="primary"
          loading={saving}
          disabled={!dirty || !parsedCandidate?.success || locked}
          onClick={() => void save()}
        >
          Save machine settings
        </Button>
      </div>
    </section>
  )
}
