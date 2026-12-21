import { Button, Checkbox, Modal, Textarea, TextInput } from '@mantine/core'
import { useState } from 'react'
import type { SessionRef } from '#lib/agents/builderSession.ts'
import type { AgentSetup, AgentBrief, AgentsReport } from '#lib/agents/types.ts'
import type { Selection } from '../../../../service/handler/collections/types.ts'
import { CollectionSelection } from '../../collections/CollectionSelection.tsx'
import { GrantReview } from '../../collections/GrantReview.tsx'
import { AgentPortrait } from '../AgentPortrait.tsx'
import { downloadBrief, type Draft, type Plan } from './brief.ts'
import { BriefPreview } from './BriefPreview.tsx'
import { withIdentity } from './identity.ts'

export type Submit = (
  brief: AgentBrief,
  access?: Selection & { revision: string },
  setup?: AgentSetup,
  session?: SessionRef,
) => Promise<void>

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
  const [panel, setPanel] = useState<'name' | 'brief' | 'approval'>()
  const [review, show] = useState(false)
  const [settings, expand] = useState(false)
  const { access, setup, fields, brief, issue } = plan
  const approval = fields.approach
    .trim()
    .replace(/^[-*] /, '')
    .split('\n')[0]
  const name = brief.name || 'your agent'
  const update = (values: Partial<Draft>) => {
    change({ ...draft, ...values })
  }
  const setField = (key: keyof typeof fields, value: string) => update({ edits: { ...draft.edits, [key]: value } })
  const regenerate = () => change(withIdentity(draft, report, brief.name))
  const identity = draft.identity
  const label = 'Create ' + name
  return (
    <div className="builder-review">
      <div className="builder-person">
        <AgentPortrait name={name} size={78} />
        <div>
          <div aria-live="polite" aria-atomic="true">
            <h1>Meet {name}</h1>
            <p>{brief.role}</p>
            {setup.appearance && <p className="builder-appearance">Photo · {setup.appearance}</p>}
          </div>
          <div className="builder-links">
            <button
              className="builder-link"
              disabled={busy}
              aria-label="Edit name and role"
              onClick={() => setPanel('name')}
            >
              Edit
            </button>
            <button
              className="builder-link"
              disabled={busy}
              onClick={regenerate}
              title={draft.portrait ? 'Suggest a new name and photo description' : 'Suggest a new name'}
            >
              Regenerate
            </button>
          </div>
        </div>
      </div>
      <p className="builder-summary">{brief.outcome}</p>
      <button className="builder-review-row" disabled={busy} onClick={() => setPanel('approval')}>
        Your approval
        <span>
          {draft.checkFirst ? 'Check the approach with me before drafting. ' : ''}
          {approval || 'Set review expectations'}
        </span>
      </button>
      <button className="builder-review-row" disabled={busy} onClick={() => setPanel('brief')}>
        Full brief
        <span>Responsibilities, success criteria and personality</span>
      </button>
      <Modal
        opened={!!panel}
        onClose={() => setPanel(undefined)}
        centered
        size="lg"
        title={panel === 'name' ? 'Name and role' : panel === 'approval' ? 'Your approval' : 'Full brief'}
      >
        {panel === 'name' ? (
          <div className="builder-name">
            <TextInput
              data-autofocus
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
            {draft.portrait && identity && (
              <Textarea
                label="Photo description"
                description="Sky sends this with the name and role to OpenAI when you create the agent."
                autosize
                minRows={2}
                maxLength={160}
                value={identity.appearance}
                disabled={busy}
                onChange={(e) =>
                  update({ identity: { ...identity, subject: undefined, appearance: e.currentTarget.value } })
                }
              />
            )}
          </div>
        ) : (
          panel && (
            <BriefPreview key={panel} approvalOnly={panel === 'approval'} plan={plan} change={setField} busy={busy} />
          )
        )}
        <div className="builder-pair builder-modal-actions">
          {panel === 'name' ? (
            <button className="builder-link" disabled={busy} onClick={regenerate}>
              {draft.portrait ? 'Regenerate name and photo description' : 'Regenerate name'}
            </button>
          ) : (
            <button disabled={busy || !!issue} className="builder-link" onClick={() => downloadBrief(plan)}>
              Download brief
            </button>
          )}
          <Button variant="primary" onClick={() => setPanel(undefined)}>
            Close
          </Button>
        </div>
      </Modal>
      <details className="builder-settings" open={settings} onToggle={(e) => expand(e.currentTarget.open)}>
        <summary>
          Settings &amp; access
          <span>
            {draft.shared ? 'Your AI connections' : 'Separate AI connections'} ·{' '}
            {access
              ? access.ids.length + (access.ids.length === 1 ? ' collection' : ' collections')
              : 'No documents shared'}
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
              description="Heartbeat can propose work for your approval. Turn this off to wait for your requests. Set its schedule in the agent’s Automations."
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
      <footer className="builder-confirm">
        {issue && <p role="alert">{issue}</p>}
        {!report.available && (
          <p role="alert">Install SmolVM on this computer to create {name}. You can save the brief now.</p>
        )}
        {error && <p role="alert">{error}</p>}
        <div className="builder-pair">
          <small>
            {setup.portrait && 'Sky creates a profile photo when OpenAI is connected. '}
            {setup.models
              ? 'Your provider’s usage rates apply.'
              : 'Connect a model in the new notebook to start chatting.'}
          </small>
          <Button
            variant="primary"
            loading={busy}
            disabled={!report.available || !!issue}
            onClick={() => (access ? show(true) : void save(brief, undefined, setup))}
          >
            {access ? 'Review access' : label}
          </Button>
        </div>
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
          confirm={(revision, reviewed) => void save(brief, { ...reviewed, revision }, setup)}
        />
      )}
    </div>
  )
}
