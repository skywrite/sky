import { Button, Checkbox, Modal, Select, Textarea, TextInput } from '@mantine/core'
import { useRef, useState } from 'react'
import type { SessionRef } from '#lib/agents/builderSession.ts'
import { plans } from '#lib/agents/resources.ts'
import type { AgentSetup, AgentBrief, AgentsReport } from '#lib/agents/types.ts'
import type { Selection } from '../../../../service/handler/collections/types.ts'
import { CollectionSelection } from '../../collections/CollectionSelection.tsx'
import { GrantReview } from '../../collections/GrantReview.tsx'
import { taskHref } from '../../settings/models/routes.ts'
import { AgentPortrait } from '../AgentPortrait.tsx'
import { CodexLogin } from '../CodexLogin.tsx'
import { LinkedFolders } from '../LinkedFolders.tsx'
import { photoAccept } from '../pictures.ts'
import { ResourceFields } from '../ResourceFields.tsx'
import { downloadBrief, type Draft, type Plan } from './brief.ts'
import { BriefPreview } from './BriefPreview.tsx'
import { resourceNeeds } from './resources.ts'

export type Submit = (
  brief: AgentBrief,
  access?: Selection & { revision: string },
  setup?: AgentSetup,
  session?: SessionRef,
) => Promise<void>

export interface ReviewPhoto {
  src?: string
  uploading: boolean
  change: (file: File | null) => Promise<void>
}

export function activeDefaultsSummary(draft: Draft): string {
  const mode =
    (draft.suggest ? 'Starts work from the brief' : 'Starts on request') +
    (draft.checkFirst ? ' (checks approach first)' : '')
  const completion = draft.finalReview ? 'Requires final review' : 'Auto-completes verified work'
  const checkout = draft.automaticPurchases ? 'Automatic checkout rules on' : ''
  let models = 'Separate AI connections'
  if (draft.shared) {
    const req = draft.requests.trim()
    const img = draft.images.trim()
    const price = draft.openRouterPrice?.trim()
    const caps = [req && `${req} req/day`, img && `${img} img/day`, price && `OpenRouter ≤ $${price}/1M`].filter(
      Boolean,
    )
    models = caps.length ? `Uses your AI connections (${caps.join(', ')})` : 'Uses your AI connections (no daily limit)'
  }
  const codex =
    draft.harness === 'codex' &&
    'Uses your Codex subscription' +
      (!draft.shared && draft.requests.trim() ? ' (' + draft.requests.trim() + ' req/day)' : '')
  return [mode, completion, checkout, codex, models].filter(Boolean).join(' · ')
}

export function ReviewStep({
  draft,
  change,
  photo,
  plan,
  report,
  save,
  regenerate,
  generating,
  identityError,
  busy: saving,
  error,
}: {
  draft: Draft
  change: (d: Draft) => void
  photo: ReviewPhoto
  plan: Plan
  report: AgentsReport
  save: Submit
  regenerate: () => void
  generating: boolean
  identityError: string
  busy: boolean
  error: string
}) {
  const [panel, setPanel] = useState<'name' | 'brief' | 'approval'>()
  const [review, show] = useState(false)
  const [settings, expand] = useState(false)
  const picker = useRef<HTMLInputElement>(null)
  const [photoError, setPhotoError] = useState('')
  const busy = saving || photo.uploading || generating
  const choosePhoto = () => picker.current?.click()
  const changePhoto = async (file: File | null) => {
    setPhotoError('')
    try {
      await photo.change(file)
    } catch (error) {
      setPhotoError(
        error instanceof Error && !(error instanceof TypeError)
          ? error.message
          : 'Couldn’t change the profile photo. Check your Sky connection and try again.',
      )
    }
  }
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
  const identity = draft.identity
  const label = 'Create ' + name
  const needs = resourceNeeds(draft)
  const showFolders = needs.has('folder') || !!draft.folders?.length
  const folders = (
    <LinkedFolders
      name={name}
      draft={draft.folders ?? []}
      change={(folders) => update({ folders })}
      needs={needs}
      disabled={busy}
    />
  )
  const collections = (
    <CollectionSelection
      context={[fields.responsibilities, fields.outcome].filter(Boolean).join('\n')}
      value={draft.selection}
      who={name}
      change={(selection) => update({ selection })}
    />
  )
  return (
    <div className="builder-review">
      <div className="builder-person">
        <input
          hidden
          ref={picker}
          type="file"
          accept={photoAccept}
          disabled={busy}
          onChange={(event) => {
            const file = event.currentTarget.files?.[0]
            event.currentTarget.value = ''
            if (file) void changePhoto(file)
          }}
        />
        <button
          className="sky-agent-photo"
          disabled={busy}
          aria-label={'Choose a profile photo for ' + name}
          onClick={choosePhoto}
        >
          <AgentPortrait
            name={name}
            size={78}
            src={photo.src}
            onImageError={() => setPhotoError('Couldn’t load the saved photo. Upload it again or remove it.')}
          />
        </button>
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
              title={setup.portrait ? 'Suggest a new name and photo description' : 'Suggest a new name'}
            >
              {generating ? 'Generating…' : draft.photoRevision ? 'Regenerate name' : 'Regenerate'}
            </button>
            <button className="builder-link" disabled={busy} onClick={choosePhoto}>
              {draft.photoRevision ? 'Change photo' : 'Upload photo'}
            </button>
            {draft.photoRevision && (
              <button className="builder-link" disabled={busy} onClick={() => void changePhoto(null)}>
                Remove photo
              </button>
            )}
          </div>
          {photo.uploading && <p role="status">Updating photo…</p>}
          {identity?.placeholder && !draft.photoRevision && !identityError && (
            <p className="builder-hint">
              Using a placeholder. Edit it or check the{' '}
              <a className="builder-link" href={taskHref('agent-identity')} target="_blank" rel="noopener noreferrer">
                identity model
              </a>{' '}
              and retry.
            </p>
          )}
          {!panel && identityError && <p role="alert">{identityError}</p>}
          {photoError && <p role="alert">{photoError}</p>}
        </div>
      </div>
      <p className="builder-summary">{brief.outcome}</p>
      {(needs.size > 0 || showFolders) && (
        <fieldset className="builder-resources" disabled={busy}>
          <legend>{needs.size ? 'Required Resources' : 'Resources'}</legend>
          {showFolders && folders}
          {needs.has('collections') && collections}
          {needs.has('datasets') && (
            <p>
              <strong>Datasets</strong> · Choose which records the agent can read, change or create in Settings →
              Resources after creation.
            </p>
          )}
          {needs.has('calendars') && (
            <p>
              <strong>Calendars</strong> · Choose availability or event details for each calendar in the agent’s
              Settings → Resources after creation.
            </p>
          )}
          {needs.has('purchasing') && (
            <p>
              <strong>Purchasing</strong> · Set up payment and approvals after creation.
            </p>
          )}
          {needs.has('accounts') && (
            <p>
              <strong>Accounts</strong> · Connect services in Accounts &amp; Permissions after creation.
            </p>
          )}
          {needs.has('repository') && (
            <p>
              <strong>GitHub</strong> · Link a repository in the agent’s Resources settings after creation.
            </p>
          )}
        </fieldset>
      )}
      <button className="builder-review-row" disabled={busy} onClick={() => setPanel('approval')}>
        Your Approval
        <span>
          {draft.checkFirst ? 'Check the approach with me before starting. ' : ''}
          {draft.finalReview ? 'Review the final result. ' : 'Finish verified work independently. '}
          {approval || 'Set review expectations'}
        </span>
      </button>
      <button className="builder-review-row" disabled={busy} onClick={() => setPanel('brief')}>
        Full Brief
        <span>Responsibilities, success criteria and personality</span>
      </button>
      <Modal
        opened={!!panel}
        onClose={() => setPanel(undefined)}
        centered
        size="lg"
        title={panel === 'name' ? 'Name and Role' : panel === 'approval' ? 'Your Approval' : 'Full Brief'}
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
            {setup.portrait && identity && (
              <Textarea
                label="Photo description"
                description="Sky sends this with the name and role to OpenAI when you create the agent."
                autosize
                minRows={2}
                maxLength={160}
                value={identity.appearance}
                disabled={busy}
                onChange={(e) =>
                  update({
                    identity: {
                      ...identity,
                      subject: undefined,
                      placeholder: undefined,
                      appearance: e.currentTarget.value,
                    },
                  })
                }
              />
            )}
          </div>
        ) : (
          panel && (
            <BriefPreview key={panel} approvalOnly={panel === 'approval'} plan={plan} change={setField} busy={busy} />
          )
        )}
        {panel === 'name' && identityError && <p role="alert">{identityError}</p>}
        <div className="builder-pair builder-modal-actions">
          {panel === 'name' ? (
            <button className="builder-link" disabled={busy} onClick={regenerate}>
              {generating
                ? 'Generating…'
                : setup.portrait
                  ? 'Regenerate name and photo description'
                  : 'Regenerate name'}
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
          Settings &amp; Access
          <span>
            {draft.harness === 'codex' && 'Codex subscription · '}
            {draft.shared ? 'Your AI connections' : 'Separate AI connections'} ·{' '}
            {access ? access.ids.length + (access.ids.length === 1 ? ' collection' : ' collections') : 'No collections'}
            {!!draft.folders?.length &&
              ' · ' + draft.folders.length + (draft.folders.length === 1 ? ' folder' : ' folders')}
          </span>
        </summary>
        {settings && (
          <fieldset disabled={busy}>
            <p>
              {name} gets a separate notebook and browser in a private VM. Time zone · {report.timezone}
            </p>
            <ResourceFields plan={draft.plan ?? plans.Standard} change={(plan) => update({ plan })} />
            <Select
              label="Coding harness"
              allowDeselect={false}
              value={draft.harness ?? 'pi'}
              data={[
                { value: 'pi', label: 'Pi' },
                { value: 'codex', label: 'Codex · ChatGPT subscription' },
              ]}
              onChange={(value) => {
                if (value === 'codex' || value === 'pi') update({ harness: value })
              }}
            />
            {draft.harness === 'codex' ? (
              <>
                <p>
                  Creating this agent gives its VM access to the Codex subscription signed in with{' '}
                  <code>codex login</code> on this Mac. Tokens stay here. Codex downloads on first use. The supervisor
                  still needs its own connection for Gemini 4 Neon.
                </p>
                <CodexLogin />
                <Select
                  label="Codex model"
                  allowDeselect={false}
                  data={[{ value: 'default', label: 'Default · GPT-6.3 Astra (High)' }, ...(report.codexModels ?? [])]}
                  value={draft.codexModel ?? 'default'}
                  onChange={(value) => update({ codexModel: value && value !== 'default' ? value : undefined })}
                />
              </>
            ) : (
              <>
                {report.codingModels?.length ? (
                  <Select
                    searchable
                    label="Coding model"
                    description="Terminal work defaults to Gemini 4 Neon (High). Change it later in this agent’s AI → Models → By Task."
                    allowDeselect={false}
                    data={[{ value: 'default', label: 'Follow Reasoning' }, ...report.codingModels]}
                    value={draft.codingModel ?? 'default'}
                    onChange={(value) =>
                      update({ codingModel: value && value !== 'default' ? value : undefined, useForReasoning: false })
                    }
                  />
                ) : null}
                {draft.codingModel && (
                  <Checkbox
                    label="Also use this model for Reasoning"
                    description="This includes the assignment supervisor, Heartbeat and other tasks that follow Reasoning in this agent’s notebook."
                    checked={!!draft.useForReasoning}
                    onChange={(e) => update({ useForReasoning: e.currentTarget.checked })}
                  />
                )}
                {draft.codingModel?.startsWith('default-openrouter-') && (
                  <p>
                    {draft.shared ? (
                      <a
                        href="/settings/connections/openrouter"
                        target="_blank"
                        rel="noopener noreferrer"
                        style={{ color: 'var(--sky-accent)' }}
                      >
                        Connect OpenRouter on this computer ↗
                      </a>
                    ) : (
                      'Connect OpenRouter in the agent’s Settings → Connections.'
                    )}
                    {!draft.useForReasoning && ' The default supervisor also needs a Gemini connection.'}
                  </p>
                )}
              </>
            )}
            <Checkbox
              label="Take initiative"
              checked={draft.suggest}
              description={
                draft.checkFirst
                  ? 'Heartbeat finds work within this role and asks you to review the approach first.'
                  : 'Heartbeat can start work within this role using the access you grant. Turn this off to wait for your requests.'
              }
              onChange={(e) => update({ suggest: e.currentTarget.checked })}
            />
            <Checkbox
              label="Watch linked folders"
              checked={draft.monitorFolders ?? true}
              disabled={!draft.suggest}
              description="Heartbeat checks for changes to readable folders that include future files. Describe the work to do in the brief."
              onChange={(e) => update({ monitorFolders: e.currentTarget.checked })}
            />
            <Checkbox
              label="Approve the approach before work starts"
              checked={draft.checkFirst}
              description="Ask before starting work. You can decide separately whether to review the result."
              onChange={(e) => update({ checkFirst: e.currentTarget.checked })}
            />
            <Checkbox
              label="Require final review"
              checked={!!draft.finalReview}
              description="Keep verified results open for your review. Permissions and approvals for each action always apply."
              onChange={(e) => update({ finalReview: e.currentTarget.checked })}
            />
            <Checkbox
              label="Use automatic checkout rules"
              checked={!!draft.automaticPurchases}
              description="Let Money apply automatic checkout rules in Work and Chat. Leave off to request review for every order. Set spending permissions separately in Money."
              onChange={(e) => update({ automaticPurchases: e.currentTarget.checked })}
            />
            <Checkbox
              label="Use my AI connections"
              checked={draft.shared}
              description={
                draft.harness === 'codex'
                  ? 'This controls API keys for other tasks. Codex uses your subscription separately.'
                  : 'Your keys stay on this computer. Set optional daily limits below.'
              }
              onChange={(e) => update({ shared: e.currentTarget.checked })}
            />
            {(draft.shared || draft.harness === 'codex') && (
              <div className="sky-agent-fields">
                <TextInput
                  type="number"
                  label="Requests per day"
                  placeholder="Unlimited"
                  min={1}
                  max={10000}
                  value={draft.requests}
                  onChange={(e) => update({ requests: e.currentTarget.value })}
                />
                {draft.shared && (
                  <TextInput
                    type="number"
                    label="Images per day"
                    placeholder="Unlimited"
                    min={0}
                    max={100}
                    value={draft.images}
                    onChange={(e) => update({ images: e.currentTarget.value })}
                  />
                )}
                <small>
                  {draft.harness === 'codex' && 'Requests include Codex. '}Leave limits blank for unlimited use. Token
                  checks do not count toward limits.
                </small>
                {draft.shared &&
                  ((draft.harness !== 'codex' && draft.codingModel?.startsWith('default-openrouter-')) ||
                    !!draft.openRouterPrice) && (
                    <TextInput
                      type="number"
                      label="OpenRouter $ per 1M tokens"
                      min={0}
                      max={1000}
                      step="any"
                      placeholder="No price ceiling"
                      description="Limits both input and output rates. Set the total credit limit on your key."
                      value={draft.openRouterPrice ?? ''}
                      onChange={(e) => update({ openRouterPrice: e.currentTarget.value })}
                    />
                  )}
              </div>
            )}
            {!showFolders && folders}
            {!needs.has('collections') && collections}
          </fieldset>
        )}
      </details>
      <footer className="builder-confirm">
        {issue && <p role="alert">{issue}</p>}
        {!report.available && (
          <p role="alert">Install SmolVM on this computer to create {name}. You can save the brief now.</p>
        )}
        {error && <p role="alert">{error}</p>}
        <p className="builder-defaults" aria-live="polite">
          {activeDefaultsSummary(draft)}
        </p>
        <div className="builder-pair">
          <small>
            {draft.photoRevision && 'Sky will use your uploaded photo. '}
            {setup.portrait && 'Sky creates a profile photo when OpenAI is connected. '}
            {draft.shared
              ? 'Your provider’s usage rates apply.'
              : 'Connect a model in the new notebook to start chatting.'}
          </small>
          <Button
            variant="primary"
            loading={saving}
            disabled={busy || !report.available || !!issue}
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
