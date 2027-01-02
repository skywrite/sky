import { Button, Drawer, Modal, TextInput } from '@mantine/core'
import { useState } from 'react'
import { RailToggle } from '../../shell/railToggle.tsx'
import { editBrief, type Draft, type Plan } from './brief.ts'
import { BriefPreview } from './BriefPreview.tsx'
import { missingAccess, resourceNeeds } from './resources.ts'
import './SetupProgress.css'

const afterCreation = {
  calendars: 'Calendars',
  datasets: 'Datasets',
  accounts: 'Accounts',
  repository: 'GitHub',
  purchasing: 'Purchasing',
} as const

function Resources({ draft }: { draft: Draft }) {
  const needs = resourceNeeds(draft)
  const count = draft.selection.ids.length
  const folders = draft.folders ?? []
  const later = (Object.keys(afterCreation) as (keyof typeof afterCreation)[])
    .filter((key) => needs.has(key))
    .map((key) => afterCreation[key])
  if (!needs.size && !folders.length && !count) return null
  return (
    <section className="builder-brief-resources">
      <h2>Required Resources</h2>
      {needs.has('folder') && !folders.length && <p>Choose a folder on your Mac during review.</p>}
      {folders.map((folder) => {
        const missing = missingAccess(needs, folder.access)
        return (
          <p key={folder.id}>
            <strong>{folder.name}</strong> · {missing.length ? 'Still needed · ' + missing.join(', ') : 'Selected'}
          </p>
        )
      })}
      {count ? (
        <p>
          {count} {count === 1 ? 'collection' : 'collections'} selected for review
        </p>
      ) : (
        needs.has('collections') && <p>Choose collections during review.</p>
      )}
      {later.length > 0 && <p>Set up after creation · {later.join(', ')}</p>}
    </section>
  )
}

export function SetupProgress({
  draft,
  plan,
  compact,
  close,
  change,
  restore,
  busy,
}: {
  draft: Draft
  plan: Plan
  compact: boolean
  close: () => void
  change: (draft: Draft) => void
  restore: (index: number) => void
  busy: boolean
}) {
  const [editing, edit] = useState(false)
  const [selected, select] = useState<number>()
  const { fields } = plan
  const proposals = draft.turns
  const version = 'v' + proposals.length
  const body = (
    <div className="sky-plan-scroll builder-brief">
      <div className="builder-pair builder-brief-profile">
        <div>
          <h2>{fields.role || 'Your agent'}</h2>
          {fields.name && <p>{fields.name}</p>}
        </div>
        <button
          type="button"
          className="builder-link"
          aria-label={editing ? 'Done editing name and role' : 'Edit name and role'}
          onClick={() => edit(!editing)}
          disabled={busy}
        >
          {editing ? 'Done' : 'Edit'}
        </button>
      </div>
      {editing && (
        <div className="builder-name">
          <TextInput
            label="Name"
            placeholder="Suggest a name at review"
            value={fields.name}
            disabled={busy}
            maxLength={40}
            onChange={(e) => change(editBrief(draft, 'name', e.currentTarget.value))}
            onBlur={() => {
              if (draft.edits.name === '') change(editBrief(draft, 'name'))
            }}
          />
          <TextInput
            label="Role"
            value={fields.role}
            disabled={busy}
            maxLength={80}
            onChange={(e) => change(editBrief(draft, 'role', e.currentTarget.value))}
          />
        </div>
      )}
      <BriefPreview draft={draft} plan={plan} approvalOnly={false} change={change} busy={busy} />
      <Resources draft={draft} />
      {proposals.length > 1 && (
        <details className="builder-brief-history">
          <summary>Earlier proposals ({proposals.length - 1})</summary>
          {proposals
            .slice(0, -1)
            .map(({ reply }, index) => (
              <div className="builder-pair" key={index}>
                <div>
                  <strong>
                    v{index + 1} · {reply.brief.role}
                  </strong>
                  <p>{reply.reflection}</p>
                </div>
                <button className="builder-link" disabled={busy} onClick={() => select(index)}>
                  Restore
                </button>
              </div>
            ))
            .reverse()}
        </details>
      )}
    </div>
  )
  return (
    <>
      {compact ? (
        <Drawer
          opened
          position="bottom"
          size="80dvh"
          onClose={close}
          title={'Agent Brief · ' + version}
          classNames={{ content: 'sky-plan-drawer', body: 'sky-plan-drawer-body', header: 'sky-plan-drawer-head' }}
        >
          <div className="sky-plan-content">{body}</div>
        </Drawer>
      ) : (
        <aside className="sky-plan-panel" aria-label="Agent Brief">
          <header>
            <h2>Agent Brief</h2>
            <span>{version}</span>
            <RailToggle open onClick={close} closeLabel="Hide brief" />
          </header>
          {body}
        </aside>
      )}
      {selected !== undefined && (
        <Modal opened centered title={'Restore v' + (selected + 1) + '?'} onClose={() => select(undefined)}>
          <p>{proposals[selected]!.reply.brief.outcome}</p>
          <p>
            This resumes the conversation at this proposal and removes later answers from the draft. Your direct edits,
            settings and access choices stay in place.
          </p>
          <div className="sky-dialog-actions">
            <Button onClick={() => select(undefined)}>Keep current draft</Button>
            <Button
              variant="primary"
              disabled={busy}
              onClick={() => {
                select(undefined)
                restore(selected)
              }}
            >
              Restore proposal
            </Button>
          </div>
        </Modal>
      )}
    </>
  )
}
