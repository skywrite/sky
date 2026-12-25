import { Button, Checkbox, Group, Modal, Radio, Stack, Text, Textarea, TextInput } from '@mantine/core'
import { useState } from 'react'
import type { StatusChange, StatusResult } from '#lib/workstreams/projectLifecycle.ts'
import type { WorkstreamRecord } from '#lib/workstreams/types.ts'
import { workstreamRequest } from './request.ts'
import './ProjectStatusDialog.css'

export type StatusTarget = { items: WorkstreamRecord[]; action: 'close' | 'reopen'; multiple?: boolean }
type Failure = { item: WorkstreamRecord; message: string }

export function ProjectStatusDialog({
  target,
  current,
  projectHref,
  busy,
  act,
  onChanged,
  onClose,
}: {
  target: StatusTarget
  current: WorkstreamRecord[]
  projectHref: (id: string) => string
  busy: boolean
  act: (action: () => Promise<void>) => Promise<void>
  onChanged: (items: WorkstreamRecord[], message: string) => void
  onClose: () => void
}) {
  const reopening = target.action === 'reopen'
  const resume = reopening && target.items[0].state === 'paused'
  const [picking, setPicking] = useState(!!target.multiple)
  const [selected, setSelected] = useState<WorkstreamRecord[]>(target.multiple ? [] : target.items)
  const [query, setQuery] = useState('')
  const [state, setState] = useState<StatusChange['state'] | null>(reopening ? 'active' : null)
  const [note, setNote] = useState('')
  const [failures, setFailures] = useState<Failure[]>([])
  const [progress, setProgress] = useState('')
  const [saved, setSaved] = useState<WorkstreamRecord[]>([])
  const matches = target.items.filter((item) => item.title.toLowerCase().includes(query.trim().toLowerCase()))
  const ids = new Set(selected.map((item) => item.id))
  const allMatched = matches.length > 0 && matches.every((item) => ids.has(item.id))
  const canPause = !selected.some((item) => item.state === 'paused')
  const count = selected.length
  const needsReview =
    failures.length > 0 &&
    selected.some((item) => current.find((record) => record.id === item.id)?.revision !== item.revision)
  const usesNotebook = selected.some((item) => item.project || !item.assignment)
  const title = reopening
    ? resume
      ? 'Resume project'
      : 'Reopen project'
    : target.multiple
      ? 'Close projects'
      : 'Close project'
  const verb = reopening ? (resume ? 'Resume' : 'Reopen') : state === 'paused' ? 'Pause' : 'Close'
  const label = `${verb} ${count === 1 ? 'project' : count + ' projects'}`
  const submit = () => {
    if (!state || !count || busy || needsReview) return
    void act(async () => {
      const changed: WorkstreamRecord[] = []
      const failed: Failure[] = []
      // Each revision belongs to the project the person reviewed. One conflict must not block the others.
      for (const item of selected) {
        if (count > 1) setProgress(`Updating ${changed.length + failed.length + 1} of ${count}…`)
        try {
          const result = await workstreamRequest<StatusResult>(`/${encodeURIComponent(item.id)}/status`, 'POST', {
            revision: item.revision,
            state,
            note: note.trim() || undefined,
          })
          changed.push(result.workstream)
        } catch (error) {
          failed.push({
            item,
            message: error instanceof Error ? error.message : 'Check your connection and try again.',
          })
        }
      }
      const successes = [...saved, ...changed]
      const total = successes.length
      const subject = total === 1 ? `“${successes[0].title}”` : `${total} projects`
      const status = reopening ? (resume ? 'resumed' : 'reopened') : state
      const where = reopening ? 'Active work' : state === 'paused' ? 'Paused' : 'Closed'
      const message = total ? `${subject} ${status}. Find ${total === 1 ? 'it' : 'them'} under ${where}.` : ''
      onChanged(changed, message)
      if (!failed.length) {
        onClose()
        return
      }
      setProgress('')
      setSaved(successes)
      setFailures(failed)
      setSelected(failed.map(({ item }) => item))
    })
  }
  const close = () => {
    if (!busy) onClose()
  }
  return (
    <Modal
      opened
      onClose={close}
      title={title}
      size="md"
      closeOnClickOutside={!busy && !note.trim()}
      closeOnEscape={!busy}
      withCloseButton={!busy}
    >
      <Stack gap="lg" className="sky-project-status">
        {picking ? (
          <>
            <TextInput
              aria-label="Find projects to close"
              placeholder="Find a project"
              value={query}
              onChange={(event) => setQuery(event.currentTarget.value)}
              autoFocus
            />
            <Group justify="space-between">
              <Text size="sm">{count} selected</Text>
              <Button
                size="xs"
                disabled={!matches.length}
                onClick={() => {
                  const matching = new Set(matches.map((item) => item.id))
                  setSelected(
                    allMatched
                      ? selected.filter((item) => !matching.has(item.id))
                      : [...selected, ...matches.filter((item) => !ids.has(item.id))],
                  )
                }}
              >
                {allMatched ? 'Clear' : 'Select all'} {matches.length}
                {query.trim() ? ' matching' : ''}
              </Button>
            </Group>
            <div className="sky-project-status-list">
              {!matches.length && <Text c="dimmed">No matches. Try another name.</Text>}
              {matches.map((item) => (
                <Checkbox
                  key={item.id}
                  label={item.title}
                  description={item.state === 'paused' ? 'Paused' : undefined}
                  checked={ids.has(item.id)}
                  onChange={(event) =>
                    setSelected(
                      event.currentTarget.checked
                        ? [...selected, item]
                        : selected.filter((other) => other.id !== item.id),
                    )
                  }
                />
              ))}
            </div>
            <Group justify="flex-end">
              <Button onClick={close}>Cancel</Button>
              <Button
                variant="primary"
                disabled={!count}
                onClick={() => {
                  if (!canPause && state === 'paused') setState(null)
                  setPicking(false)
                }}
              >
                Continue
              </Button>
            </Group>
          </>
        ) : (
          <>
            {failures.length ? (
              <div role="alert">
                {!!saved.length && <Text>{saved.length} updated. Only the remaining projects will be retried.</Text>}
                {failures.map(({ item, message }) => {
                  const latest = current.find((record) => record.id === item.id)
                  const reviewed = selected.find((record) => record.id === item.id)
                  return (
                    <div key={item.id} className="sky-project-status-failure">
                      <strong>{item.title}</strong> — {message}
                      {latest && latest.revision !== reviewed?.revision && (
                        <Text size="sm">
                          <a href={projectHref(item.id)} target="_blank" rel="noreferrer">
                            Review latest project ↗
                          </a>
                          {latest.state !== item.state && ` Now ${latest.state}.`}
                        </Text>
                      )}
                      {latest && latest.revision !== reviewed?.revision && latest.state === item.state && (
                        <Button
                          size="xs"
                          disabled={busy}
                          onClick={() =>
                            setSelected(selected.map((record) => (record.id === item.id ? latest : record)))
                          }
                        >
                          Use latest version of {latest.title}
                        </Button>
                      )}
                    </div>
                  )
                })}
              </div>
            ) : (
              <div className="sky-project-status-summary">
                {selected.map((item) => (
                  <Text fw={550} key={item.id}>
                    {item.title}
                  </Text>
                ))}
              </div>
            )}
            {reopening ? (
              <Text>Return this project to Active work. Sky will use its existing permissions and schedules.</Text>
            ) : (
              <>
                <Radio.Group
                  label={count > 1 ? 'What happened to these projects?' : 'What happened?'}
                  readOnly={!!saved.length}
                  value={state ?? ''}
                  onChange={(value) => setState(value as StatusChange['state'])}
                >
                  <Stack mt="sm" gap="md">
                    <Radio
                      disabled={busy || !!saved.length}
                      value="completed"
                      label="Completed"
                      description="We achieved the outcome."
                    />
                    <Radio
                      disabled={busy || !!saved.length}
                      value="canceled"
                      label="Canceled"
                      description="We’re no longer pursuing it."
                    />
                    {canPause && (
                      <Radio
                        disabled={busy || !!saved.length}
                        value="paused"
                        label="Paused"
                        description="We may resume later."
                      />
                    )}
                  </Stack>
                </Radio.Group>
                <Textarea
                  label={count > 1 ? 'Note for each project (optional)' : 'Note (optional)'}
                  value={note}
                  onChange={(event) => setNote(event.currentTarget.value)}
                  autosize
                  minRows={2}
                  maxRows={5}
                  maxLength={2000}
                  disabled={busy}
                />
                <Text c="dimmed" size="sm">
                  Sky stops ongoing work. Documents, decisions and history stay available.
                </Text>
              </>
            )}
            {usesNotebook && (
              <Text c="dimmed" size="sm">
                {reopening
                  ? 'Sky moves the folder back to open.'
                  : state === 'paused'
                    ? 'Sky moves notebook folders to hold.'
                    : state
                      ? 'Sky moves notebook folders to the yearly archive.'
                      : 'Sky moves notebook folders to match your choice.'}{' '}
                Sky updates the overview and logs the change in your day file.{' '}
                {selected.some((item) => item.project) &&
                  'Files added manually to collections may need to be added again.'}
              </Text>
            )}
            <Group justify="flex-end">
              {target.multiple && !failures.length && (
                <Button disabled={busy} onClick={() => setPicking(true)}>
                  Back
                </Button>
              )}
              <Button disabled={busy} onClick={close}>
                {failures.length ? 'Done' : 'Cancel'}
              </Button>
              <Button variant="primary" disabled={!state || busy || needsReview} onClick={submit}>
                {progress || (failures.length ? 'Retry' : label)}
              </Button>
            </Group>
          </>
        )}
      </Stack>
    </Modal>
  )
}
