import { Button, Modal, Select, TextInput } from '@mantine/core'
import { type FormEvent, useEffect, useState } from 'react'
import { announceChanged } from './explorerDelete.tsx'
import { folderMetaOf } from './folderMeta.ts'
import { fileHref } from './routes.ts'

export interface NewNoteModalProps {
  opened: boolean
  /** Current folder path when inside a directory; '' when opened from root `/explorer`. */
  dir: string
  /** Available root folders when choosing a destination from `/explorer`. */
  folderChoices?: string[]
  onClose: () => void
  onCreated: (to: string) => void
}

const EMPTY_CHOICES: string[] = []

/** Modal for creating a timestamped Markdown note directly inside a notebook folder. */
export function NewNoteModal({ opened, dir, folderChoices = EMPTY_CHOICES, onClose, onCreated }: NewNoteModalProps) {
  const [title, setTitle] = useState('')
  const [targetDir, setTargetDir] = useState(dir || folderChoices[0] || '')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const firstChoice = folderChoices[0] ?? ''

  useEffect(() => {
    if (!opened) return
    setTitle('')
    setError(null)
    setSaving(false)
    setTargetDir(dir || firstChoice)
  }, [opened, dir, firstChoice])

  const submit = async (event: FormEvent) => {
    event.preventDefault()
    const trimmed = title.trim()
    const destination = dir || targetDir
    if (!trimmed) {
      setError('Enter a title for the new note.')
      return
    }
    if (!destination) {
      setError('Choose a folder for the new note.')
      return
    }
    setSaving(true)
    setError(null)
    try {
      const response = await fetch('/explorer/_api/create', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ dir: destination, title: trimmed }),
      })
      const body = (await response.json().catch(() => ({}))) as { path?: string; message?: string }
      if (!response.ok || !body.path) {
        throw new Error(body.message ?? 'Could not create the note.')
      }
      announceChanged(destination)
      onClose()
      onCreated(`${fileHref(body.path)}?edit`)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not create the note.')
      setSaving(false)
    }
  }

  const showFolderPicker = !dir && folderChoices.length > 0

  return (
    <Modal opened={opened} onClose={onClose} title="New note" centered size="md">
      <form className="sky-exp-modal-form" onSubmit={(event) => void submit(event)}>
        <TextInput
          label="Title"
          placeholder="e.g. Launch Checklist"
          value={title}
          onChange={(event) => setTitle(event.currentTarget.value)}
          data-autofocus
          disabled={saving}
        />
        {showFolderPicker ? (
          <Select
            label="Folder"
            value={targetDir}
            onChange={(value) => setTargetDir(value ?? '')}
            data={folderChoices.map((slug) => ({
              value: slug,
              label: `${folderMetaOf(slug).label} (${slug}/)`,
            }))}
            disabled={saving}
          />
        ) : dir ? (
          <p className="sky-exp-modal-hint">
            Saves as a timestamped Markdown note inside <code>{dir}/</code>.
          </p>
        ) : null}
        {error && (
          <p className="sky-exp-modal-error" role="alert">
            {error}
          </p>
        )}
        <div className="sky-dialog-actions">
          <Button variant="secondary" onClick={onClose} disabled={saving}>
            Cancel
          </Button>
          <Button type="submit" variant="primary" loading={saving} disabled={!title.trim()}>
            Create note
          </Button>
        </div>
      </form>
    </Modal>
  )
}
