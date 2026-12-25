import { Button, Checkbox, Group, SegmentedControl, Stack, Text, TextInput } from '@mantine/core'
import { useEffect, useState } from 'react'
import {
  folderLabels,
  type FolderAccess,
  type FolderCommand,
  type LinkedFolder,
  type Selection,
} from '#lib/agents/folders/protocol.ts'
import type { ResourceNeed } from '#lib/agents/interview.ts'
import type { AgentSummary } from '#lib/agents/types.ts'
import { missingAccess } from './builder/resources.ts'
import { request } from './request.ts'
import { SettingsSheet } from './settings/SettingsSheet.tsx'

type Props =
  | { agent: AgentSummary }
  | {
      name: string
      draft: Selection[]
      change: (items: Selection[]) => void
      disabled: boolean
      needs?: Set<ResourceNeed>
    }
const permissions = ['read', 'create', 'mkdir', 'move', 'modify', 'trash'] as const
const modes = [
  { label: 'Deny', value: 'off' },
  { label: 'Ask', value: 'review' },
  { label: 'Allow', value: 'allow' },
]
function summary(folder: Selection) {
  const { files, bytes, types } = folder.access.subfolders ? folder.preview.all : folder.preview.top
  if (!files) return 'No files in this selection'
  const unit = bytes >= 1e9 ? 'GB' : bytes >= 1e6 ? 'MB' : bytes >= 1e3 ? 'KB' : 'B'
  const scale = { B: 1, KB: 1e3, MB: 1e6, GB: 1e9 }[unit]
  return [
    files.toLocaleString() + (files === 1 ? ' file' : ' files'),
    types.join(', ').toUpperCase(),
    (bytes / scale).toLocaleString(undefined, { maximumFractionDigits: 1 }) + ' ' + unit,
  ].join(' · ')
}

function accessSummary(access: FolderAccess) {
  const changes = permissions.filter((key) => key !== 'read' && access[key] !== 'off')
  return [
    access.read ? (changes.length ? 'Read' : 'Read only') : changes.length ? '' : 'No file access',
    access.subfolders && 'Includes subfolders',
    ...changes.map((key) => folderLabels[key] + (access[key] === 'review' ? ' (ask)' : '')),
  ]
    .filter(Boolean)
    .join(' · ')
}

const post = (body: unknown) => ({
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(body),
})

export function LinkedFolders(props: Props) {
  const agent = 'agent' in props ? props.agent : undefined
  const name = 'agent' in props ? props.agent.name : props.name
  const path = agent && '/' + agent.key + '/folders'
  const [linked, setLinked] = useState<LinkedFolder[]>()
  const [edit, setEdit] = useState<Selection>()
  const [removing, setRemoving] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [revision, reload] = useState(0)
  const rows = 'draft' in props ? props.draft : linked
  const current = linked?.find((row) => row.id === edit?.id)
  const editing = rows?.some((row) => row.id === edit?.id)
  const disabled = busy || ('disabled' in props && props.disabled)
  const needs = 'needs' in props ? props.needs : undefined
  const hint = (access: FolderAccess) => {
    const missing = needs && missingAccess(needs, access)
    if (missing?.length) return <div className="sky-as-set-sub">Still needed for this work · {missing.join(' · ')}</div>
  }

  useEffect(() => {
    if (!path) return
    const controller = new AbortController()
    void request<LinkedFolder[]>(path, { signal: controller.signal })
      .then((data) => {
        if (!controller.signal.aborted) setLinked(data)
      })
      .catch((cause) => {
        if (!controller.signal.aborted) setError(cause.message)
      })
    return () => controller.abort()
  }, [path, revision])

  const close = () => {
    setError('')
    setRemoving(false)
    setEdit(undefined)
  }
  const run = async (fn: () => Promise<void>) => {
    setBusy(true)
    setError('')
    try {
      await fn()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not update this folder. Try again.')
    } finally {
      setBusy(false)
    }
  }
  const choose = () =>
    run(async () => {
      const { selection } = await request<{ selection: Selection | null }>('/folders/pick', post({}))
      if (selection) setEdit(selection)
    })
  const save = (action: 'save' | 'suspend' | 'revoke') =>
    run(async () => {
      if (!edit) return
      const selection = { ...edit, name: edit.name.trim() }
      if ('draft' in props) {
        props.change(
          action === 'revoke'
            ? props.draft.filter((row) => row.id !== edit.id)
            : editing
              ? props.draft.map((row) => (row.id === edit.id ? selection : row))
              : [...props.draft, selection],
        )
      } else {
        const registration = props.agent.registration
        let command: FolderCommand
        if (!current) command = { action: 'link', registration, selection }
        else {
          const target = { registration, id: current.id, version: current.version }
          if (action === 'suspend') command = { ...target, action, suspended: !current.suspended }
          else if (action === 'revoke') command = { ...target, action }
          else command = { ...target, action: 'edit', name: selection.name, access: selection.access }
        }
        setLinked(await request<LinkedFolder[]>(path!, post(command)))
      }
      close()
    })
  const change = (access: Partial<FolderAccess>) => {
    if (edit) setEdit({ ...edit, access: { ...edit.access, ...access } })
  }
  const problem = error && (
    <Text c="red" role="alert">
      {error}
    </Text>
  )
  return (
    <section className="sky-as-block" aria-label="Linked Folders">
      <div className="sky-as-block-head">
        <span>Linked Folders</span>
        <Button
          variant={needs?.has('folder') && !rows?.length ? 'primary' : 'primary-quiet'}
          size="sm"
          disabled={disabled || !rows}
          onClick={choose}
        >
          {busy && !edit ? 'Choose on your Mac…' : 'Link folder'}
        </Button>
      </div>
      <div className="sky-as-block-pad">
        {!edit && problem}
        {!rows &&
          (error ? (
            <Button
              onClick={() => {
                setError('')
                reload(revision + 1)
              }}
            >
              Retry
            </Button>
          ) : (
            <Text>Loading folders…</Text>
          ))}
        {rows?.length === 0 && (
          <Text c="dimmed">
            {needs?.has('folder') ? (
              'This work needs files on your Mac.'
            ) : (
              <>Choose a folder on your Mac for {name} to work with.</>
            )}{' '}
            Access starts read-only.
          </Text>
        )}
        {rows?.map((row) => (
          <div key={row.id} className="sky-as-set-row">
            <div className="sky-as-set-txt" style={{ overflowWrap: 'anywhere' }}>
              <div className="sky-as-set-label">{row.name}</div>
              <div className="sky-as-set-sub">
                {'suspended' in row && row.suspended ? 'Suspended' : accessSummary(row.access)}
              </div>
              {hint(row.access)}
            </div>
            <Button
              size="sm"
              disabled={disabled}
              onClick={() => {
                setError('')
                setEdit(row)
              }}
            >
              {agent ? 'Manage' : 'Edit'}
            </Button>
          </div>
        ))}
      </div>
      <SettingsSheet
        opened={!!edit}
        title={removing ? 'Unlink folder?' : editing ? 'Folder Access' : 'Link Folder'}
        onClose={() => {
          if (!busy) close()
        }}
      >
        {edit &&
          (removing ? (
            <Stack>
              <Text>
                {name} will lose access to “{edit.name}”. Files on your Mac stay where they are.
              </Text>
              {problem}
              <Group justify="end">
                <Button disabled={busy} onClick={() => setRemoving(false)}>
                  Cancel
                </Button>
                <Button variant="primary" loading={busy} onClick={() => save('revoke')}>
                  Unlink folder
                </Button>
              </Group>
            </Stack>
          ) : (
            <Stack gap="md">
              <TextInput
                label="Folder name"
                value={edit.name}
                maxLength={100}
                disabled={busy}
                onChange={(event) => setEdit({ ...edit, name: event.currentTarget.value })}
              />
              <div>
                {current && <Text style={{ overflowWrap: 'anywhere' }}>{current.location}</Text>}
                <Text c="dimmed">
                  {current ? 'At linking · ' : ''}
                  {summary(edit)}
                </Text>
                {hint(edit.access)}
              </div>
              <Checkbox
                label="Include subfolders"
                checked={edit.access.subfolders}
                disabled={busy}
                onChange={(event) => change({ subfolders: event.currentTarget.checked })}
              />
              <Checkbox
                label="Include future files"
                checked={edit.access.future}
                disabled={busy}
                description="Also give access to files you add later."
                onChange={(event) => change({ future: event.currentTarget.checked })}
              />
              <Stack gap="xs">
                {permissions.map((key) => (
                  <Group key={key} gap="xs" justify="space-between" wrap="nowrap">
                    <Text>{folderLabels[key]}</Text>
                    <SegmentedControl
                      aria-label={folderLabels[key]}
                      disabled={busy}
                      style={{ flexShrink: 0 }}
                      data={key === 'read' ? modes.filter((mode) => mode.value !== 'review') : modes}
                      value={key === 'read' ? (edit.access.read ? 'allow' : 'off') : edit.access[key]}
                      onChange={(value) => change({ [key]: key === 'read' ? value === 'allow' : value })}
                    />
                  </Group>
                ))}
              </Stack>
              {edit.access.mkdir !== 'off' && !edit.access.subfolders && (
                <Text role="alert">Include subfolders to let {name} create and use them.</Text>
              )}
              <Text c="dimmed">Ask sends each change to Needs You. Changes affect the originals on your Mac.</Text>
              {problem}
              <Group justify="space-between">
                <Group gap="xs">
                  {current && (
                    <Button disabled={busy} onClick={() => save('suspend')}>
                      {current.suspended ? 'Resume' : 'Suspend'}
                    </Button>
                  )}
                  {editing && (
                    <Button disabled={busy} onClick={() => (current ? setRemoving(true) : save('revoke'))}>
                      {current ? 'Unlink' : 'Remove'}
                    </Button>
                  )}
                </Group>
                <Group gap="xs">
                  <Button disabled={busy} onClick={close}>
                    Cancel
                  </Button>
                  <Button
                    variant="primary"
                    loading={busy}
                    disabled={!edit.name.trim() || (edit.access.mkdir !== 'off' && !edit.access.subfolders)}
                    onClick={() => save('save')}
                  >
                    {editing ? 'Save access' : agent ? 'Link folder' : 'Add folder'}
                  </Button>
                </Group>
              </Group>
            </Stack>
          ))}
      </SettingsSheet>
    </section>
  )
}
