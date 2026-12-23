import { Avatar, Button, FileButton, Group, Modal, Stack, Text, TextInput, Textarea } from '@mantine/core'
import { useState } from 'react'
import { agentName, type AgentSummary } from '#lib/agents/types.ts'
import { portrait } from './pictures.ts'
import { request } from './request.ts'

async function upload(file: File) {
  if (file.size > 8 * 1024 * 1024 || !['image/jpeg', 'image/png', 'image/webp'].includes(file.type))
    throw new Error('Choose a PNG, JPEG or WebP photo up to 8 MB.')
  const bitmap = await createImageBitmap(file)
  try {
    const canvas = document.createElement('canvas')
    const size = Math.min(bitmap.width, bitmap.height)
    canvas.width = canvas.height = Math.min(1024, size)
    canvas
      .getContext('2d')!
      .drawImage(
        bitmap,
        (bitmap.width - size) / 2,
        (bitmap.height - size) / 2,
        size,
        size,
        0,
        0,
        canvas.width,
        canvas.height,
      )
    return canvas.toDataURL('image/png').split(',')[1]!
  } finally {
    bitmap.close()
  }
}

export function EditIdentity({
  agent,
  refresh,
  notebook,
  onSaved,
}: {
  agent: AgentSummary
  refresh: () => void
  notebook?: string
  onSaved?: (message: string) => void
}) {
  const [draft, setDraft] = useState<{
    name: string
    role: string
    revision: number
    photo?: string | null
    appearance: string
  }>()
  const [busy, setBusy] = useState<'generate' | 'save' | 'upload'>()
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const path = '/' + agent.key
  const photo =
    draft?.photo === undefined ? portrait(agent)?.src : draft.photo ? 'data:image/png;base64,' + draft.photo : undefined
  const valid = draft && agentName.test(draft.name.trim()) && !!draft.role.trim()
  async function change(action: 'generate' | 'save' | 'upload', file?: File) {
    if (!draft || busy) return
    setBusy(action)
    setError('')
    try {
      const { appearance, photo, ...fields } = draft
      const post = (body: object) => ({
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ ...fields, registration: agent.registration, ...body }),
      })
      if (action === 'save') {
        const result = await request<{ pending: boolean }>(path + '/profile', post({ action: 'identity', photo }))
        setDraft(undefined)
        const message = result.pending
          ? 'Profile saved. The agent’s notebook will update on the next start.'
          : 'Profile saved.'
        if (onSaved) onSaved(message)
        else setNotice(message)
        refresh()
      } else {
        const picture = file
          ? await upload(file)
          : (await request<{ photo: string }>(path + '/preview', post({ appearance }))).photo
        setDraft({ ...draft, photo: picture })
      }
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(undefined)
    }
  }
  return (
    <>
      <Button
        variant="secondary"
        disabled={!!agent.portraitPending}
        onClick={() => {
          setError('')
          setNotice('')
          setDraft({ name: agent.name, role: agent.role, revision: agent.revision ?? 0, appearance: '' })
        }}
      >
        Edit profile
      </Button>
      {!onSaved && notice && (
        <Text role="status" size="sm">
          {notice}
        </Text>
      )}
      <Modal
        title="Edit Profile"
        size="lg"
        centered
        opened={!!draft}
        onClose={() => {
          if (!busy) setDraft(undefined)
        }}
      >
        {draft && (
          <Stack>
            <Group>
              <Avatar src={photo} size={80} radius="50%">
                {draft.name.trim()[0]?.toUpperCase()}
              </Avatar>
              <FileButton
                onChange={(file) => {
                  if (file) void change('upload', file)
                }}
                accept="image/png,image/jpeg,image/webp"
              >
                {(props) => (
                  <Button {...props} disabled={!!busy}>
                    Upload photo
                  </Button>
                )}
              </FileButton>
              {photo && (
                <Button variant="secondary" disabled={!!busy} onClick={() => setDraft({ ...draft, photo: null })}>
                  Remove photo
                </Button>
              )}
            </Group>
            <TextInput
              label="Display name"
              maxLength={40}
              description="Your agent’s links stay the same."
              error={
                draft.name.trim() && !agentName.test(draft.name.trim())
                  ? 'Start with a letter or number. Use letters, numbers, spaces or hyphens.'
                  : undefined
              }
              value={draft.name}
              disabled={!!busy}
              onChange={(e) => setDraft({ ...draft, name: e.currentTarget.value })}
            />
            <TextInput
              label="Role"
              maxLength={80}
              value={draft.role}
              disabled={!!busy}
              onChange={(e) => setDraft({ ...draft, role: e.currentTarget.value })}
            />
            <details>
              <summary>Generate a photo</summary>
              <Stack gap="sm" mt="sm">
                <Textarea
                  label="Photo description"
                  maxLength={160}
                  value={draft.appearance}
                  disabled={!!busy}
                  onChange={(e) => setDraft({ ...draft, appearance: e.currentTarget.value })}
                />
                <Text size="sm">
                  Each preview sends the name, role and description to OpenAI. Image charges apply even if you cancel.
                </Text>
                <Button disabled={!!busy || !valid} loading={busy === 'generate'} onClick={() => change('generate')}>
                  {draft.photo ? 'Regenerate preview' : 'Generate preview'}
                </Button>
              </Stack>
            </details>
            <Text size="sm">
              {notebook ? (
                <a
                  style={{ color: 'var(--sky-accent)' }}
                  href={notebook + 'settings/me'}
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  Edit personality and instructions in About Me ↗
                </a>
              ) : (
                'Start this agent and open Settings → About Me in its notebook to edit personality and instructions.'
              )}
            </Text>
            {draft.photo !== undefined && portrait(agent) && (
              <Text size="sm">Saving moves the previous photo to Trash.</Text>
            )}
            {error && <div role="alert">{error}</div>}
            <Group justify="end">
              <Button disabled={!!busy} onClick={() => setDraft(undefined)}>
                Cancel
              </Button>
              <Button
                variant="primary"
                disabled={!valid || !!busy}
                loading={busy === 'save'}
                onClick={() => change('save')}
              >
                Save profile
              </Button>
            </Group>
          </Stack>
        )}
      </Modal>
    </>
  )
}
