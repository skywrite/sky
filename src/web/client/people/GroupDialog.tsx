import { Button, Modal, Select, Textarea, TextInput } from '@mantine/core'
import { useState } from 'react'
import type { GroupDetail, PeopleIndex, ProfileSummary } from '../../../service/handler/people/types.ts'
import { useDialogTitle } from '../lib/useDialogTitle.ts'
import { peopleApi } from './peopleApi.ts'

export type GroupAction =
  | { kind: 'create' }
  | { kind: 'add'; group: GroupDetail }
  | { kind: 'remove'; group: GroupDetail; person: ProfileSummary }

export function GroupDialog({
  action,
  index,
  close,
  saved,
}: {
  action: GroupAction
  index: PeopleIndex
  close: () => void
  saved: (name: string, exists: boolean) => void
}) {
  const [name, setName] = useState('')
  const [notes, setNotes] = useState('')
  const [org, setOrg] = useState<string | null>(null)
  const [person, setPerson] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const title =
    action.kind === 'create'
      ? 'Create group'
      : action.kind === 'add'
        ? `Add a person to ${action.group.name}`
        : `Remove from ${action.group.name}?`
  useDialogTitle(`sky · ${title}`)

  const members = new Set(action.kind === 'add' ? action.group.members.map((p) => p.id) : [])
  const choices =
    action.kind === 'add'
      ? index.people.filter((p) => !members.has(p.id)).sort((a, b) => a.name.localeCompare(b.name))
      : []
  const names = new Set<string>()
  const repeated = new Set<string>()
  for (const p of choices) {
    if (names.has(p.name)) repeated.add(p.name)
    names.add(p.name)
  }

  const submit = async () => {
    if (busy) return
    setBusy(true)
    setError('')
    try {
      if (action.kind === 'create') {
        const created = await peopleApi<{ name: string }>('/group', { name, notes, org: org ?? undefined })
        saved(created.name, true)
      } else {
        const result = await peopleApi<{ name: string; exists: boolean }>('/membership', {
          name: action.group.name,
          id: action.kind === 'add' ? person : action.person.id,
          member: action.kind === 'add',
        })
        saved(result.name, result.exists)
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not save this change. Try again.')
      setBusy(false)
    }
  }

  return (
    <Modal
      opened
      onClose={() => {
        if (!busy) close()
      }}
      title={title}
      centered
    >
      <form
        className="sky-people-form"
        onSubmit={(event) => {
          event.preventDefault()
          void submit()
        }}
      >
        {action.kind === 'create' ? (
          <>
            <TextInput
              data-autofocus
              required
              label="Group name"
              placeholder="Engineering leadership"
              maxLength={300}
              value={name}
              onChange={(e) => setName(e.currentTarget.value)}
            />
            {index.orgs.length > 0 && (
              <Select
                searchable
                clearable
                label="Organization (optional)"
                data={[...new Set(index.orgs.map((o) => o.name).filter(Boolean))].sort()}
                value={org}
                onChange={setOrg}
              />
            )}
            <Textarea
              autosize
              minRows={3}
              label="Notes (optional)"
              placeholder="What brings this group together?"
              value={notes}
              onChange={(e) => setNotes(e.currentTarget.value)}
            />
            <p className="sky-people-muted">You can add people after creating the group.</p>
          </>
        ) : action.kind === 'add' ? (
          <Select
            data-autofocus
            searchable
            label="Person"
            placeholder="Search people"
            nothingFoundMessage="No matching people"
            value={person}
            onChange={setPerson}
            data={choices.map((p) => ({
              value: p.id,
              label: [p.name || 'Unnamed profile', p.title, p.current[0]?.name, repeated.has(p.name) && p.id]
                .filter(Boolean)
                .join(' · '),
            }))}
          />
        ) : (
          <p>
            Remove <strong>{action.person.name}</strong> from this group? Their profile and other group memberships will
            stay in place.
          </p>
        )}
        {error && (
          <p className="sky-people-error" role="alert">
            {error}
          </p>
        )}
        <div className="sky-people-form-actions">
          <Button onClick={close} disabled={busy}>
            Cancel
          </Button>
          <Button
            variant="primary"
            type="submit"
            loading={busy}
            disabled={action.kind === 'create' ? !name.trim() : action.kind === 'add' && !person}
          >
            {action.kind === 'create' ? 'Create group' : action.kind === 'add' ? 'Add to group' : 'Remove'}
          </Button>
        </div>
      </form>
    </Modal>
  )
}
