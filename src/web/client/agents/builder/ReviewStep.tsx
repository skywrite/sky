import { Button, Checkbox, TextInput } from '@mantine/core'
import { useState } from 'react'
import type { AgentSetup, AgentBrief, AgentsReport } from '#lib/agents/types.ts'
import type { Selection } from '../../../../service/handler/collections/types.ts'
import { CollectionSelection } from '../../collections/CollectionSelection.tsx'
import { GrantReview } from '../../collections/GrantReview.tsx'
import { AgentPortrait } from '../AgentPortrait.tsx'
import { downloadBrief, suggestName, type Draft, type Plan } from './brief.ts'
import { BriefPreview } from './BriefPreview.tsx'

export type Submit = (brief: AgentBrief, access?: Selection & { revision: string }, setup?: AgentSetup) => Promise<void>

export function ReviewStep({
  draft,
  change,
  plan,
  report,
  save,
  busy,
  error,
}: {
  draft: Draft
  change: (d: Draft) => void
  plan: Plan
  report: AgentsReport
  save: Submit
  busy: boolean
  error: string
}) {
  const [approved, confirm] = useState(false)
  const [review, show] = useState(false)
  const [settings, expand] = useState(false)
  const [identity, edit] = useState(false)
  const { access, setup, fields, brief, issue } = plan
  const consent = setup.models || setup.portrait
  const name = brief.name || 'your agent'
  const update = (values: Partial<Draft>) => {
    confirm(false)
    change({ ...draft, ...values })
  }
  const setField = (key: keyof typeof fields, value: string) => update({ edits: { ...draft.edits, [key]: value } })
  const label = 'Create ' + name
  return (
    <div className="builder-review">
      <div className="builder-person">
        <AgentPortrait name={name} size={78} />
        <div>
          <h1>Meet {name}</h1>
          <p>{brief.role}</p>
          <div className="builder-links">
            <button className="builder-link" disabled={busy} onClick={() => edit(!identity)}>
              {identity ? 'Done' : 'Edit name and role'}
            </button>
            <button
              className="builder-link"
              disabled={busy}
              onClick={() => setField('name', suggestName(name, report))}
            >
              Suggest another name
            </button>
          </div>
        </div>
      </div>
      {identity && (
        <div className="sky-agent-fields">
          <TextInput
            autoFocus
            label="Name"
            maxLength={40}
            value={fields.name}
            disabled={busy}
            onChange={(e) => setField('name', e.currentTarget.value)}
          />
          <TextInput
            label="Role"
            maxLength={80}
            value={fields.role}
            disabled={busy}
            onChange={(e) => setField('role', e.currentTarget.value)}
          />
        </div>
      )}
      <BriefPreview plan={plan} change={setField} busy={busy} />
      <details className="builder-settings" open={settings} onToggle={(e) => expand(e.currentTarget.open)}>
        <summary>
          Settings &amp; access
          <span>
            {draft.suggest ? 'Suggest new work' : 'Wait for my request'} ·{' '}
            {draft.checkFirst ? 'Check the approach first' : 'Review the result'} ·{' '}
            {draft.shared ? 'Shared models' : 'Separate models'} ·{' '}
            {access ? access.ids.length + (access.ids.length === 1 ? ' collection' : ' collections') : 'No collections'}
          </span>
        </summary>
        {settings && (
          <fieldset disabled={busy}>
            <p>
              {name} gets a separate notebook and browser in a private VM. Time zone · {report.timezone}
            </p>
            <Checkbox
              label="Suggest new work"
              checked={draft.suggest}
              onChange={(e) => update({ suggest: e.currentTarget.checked })}
            />
            <Checkbox
              label="Check the approach before drafting"
              checked={draft.checkFirst}
              description="You’ll still review the final result. Sending, publishing and purchases require separate permission."
              onChange={(e) => update({ checkFirst: e.currentTarget.checked })}
            />
            <Checkbox
              label="Use my AI connections"
              checked={draft.shared}
              description="Your keys stay on this computer. You pay for model usage within your daily limits."
              onChange={(e) => update({ shared: e.currentTarget.checked })}
            />
            {draft.shared && (
              <div className="sky-agent-fields">
                <TextInput
                  type="number"
                  label="Requests per day"
                  min={1}
                  max={10000}
                  value={draft.requests}
                  onChange={(e) => update({ requests: e.currentTarget.value })}
                />
                <TextInput
                  type="number"
                  label="Images per day"
                  min={0}
                  max={100}
                  value={draft.images}
                  onChange={(e) => update({ images: e.currentTarget.value })}
                />
                <small>Images, token counts and retries count toward the daily request limit.</small>
              </div>
            )}
            <CollectionSelection value={draft.selection} who={name} change={(selection) => update({ selection })} />
          </fieldset>
        )}
      </details>
      <Checkbox
        label="Generate a profile photo"
        description="OpenAI will use the name and role to generate one paid image at creation."
        checked={draft.portrait}
        disabled={busy}
        onChange={(e) => update({ portrait: e.currentTarget.checked })}
      />
      {!draft.shared && (
        <p className="builder-hint">
          To chat,{' '}
          <button className="builder-link" disabled={busy} onClick={() => expand(true)}>
            share your AI connections
          </button>{' '}
          or connect a provider in {name}’s notebook after setup.
        </p>
      )}
      {consent && (
        <Checkbox
          disabled={busy}
          label={
            'I approve ' +
            (setup.models && setup.portrait
              ? 'model sharing and portrait generation'
              : setup.models
                ? 'model sharing'
                : 'portrait generation') +
            ' and any provider charges.'
          }
          checked={approved}
          onChange={(e) => confirm(e.currentTarget.checked)}
        />
      )}
      {issue && <p role="alert">{issue}</p>}
      {!report.available && (
        <p role="alert">Install SmolVM on this computer to create {name}. You can save the brief now.</p>
      )}
      {error && <p role="alert">{error}</p>}
      <footer className="builder-pair">
        <div className="builder-links">
          <button disabled={busy || !!issue} className="builder-link" onClick={() => downloadBrief(plan)}>
            Download brief
          </button>
        </div>
        <Button
          variant="primary"
          loading={busy}
          disabled={!report.available || !!issue || (!!consent && !approved)}
          onClick={() => (access ? show(true) : void save(brief, undefined, setup))}
        >
          {access ? 'Review access' : label}
        </Button>
      </footer>
      {review && access && (
        <GrantReview
          selection={access}
          who={name}
          agent
          label={label}
          busy={busy}
          error={error}
          close={() => show(false)}
          confirm={(revision) => void save(brief, { ...access, revision }, setup)}
        />
      )}
    </div>
  )
}
