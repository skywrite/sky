import { Button, Checkbox, Group, Modal, Stack, Text, TextInput } from '@mantine/core'
import { useEffect, useState } from 'react'
import type { RepositoryReport } from '#lib/agents/repositories.ts'
import type { AgentSummary } from '#lib/agents/types.ts'
import { request } from './request.ts'

export function Repositories({ agent, work = false }: { agent: AgentSummary; work?: boolean }) {
  const [report, setReport] = useState<RepositoryReport>()
  const [name, setName] = useState('')
  const [dialog, open] = useState<string>()
  const [title, setTitle] = useState('')
  const [approve, confirm] = useState(false)
  const [error, warn] = useState('')
  const [busy, wait] = useState(false)
  const path = '/' + agent.key + '/repositories'
  const running = agent.status === 'running' || agent.status === 'degraded'
  useEffect(() => {
    const controller = new AbortController()
    request<RepositoryReport>(path, { signal: controller.signal }).then(
      (r) => {
        if (!controller.signal.aborted) setReport(r)
      },
      (e) => {
        if (!controller.signal.aborted) warn(e.message)
      },
    )
    return () => controller.abort()
  }, [path])
  const review = report?.review
  const selected = report?.entries.find((r) => r.id === (dialog === 'review' ? review?.id : dialog))
  const send = async (input: object) => {
    wait(true)
    warn('')
    try {
      const data = await request<RepositoryReport>(path, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ ...input, registration: agent.registration }),
      })
      setReport(data)
      confirm(false)
      setTitle('')
      setName('')
      open(data.review ? 'review' : undefined)
    } catch (e) {
      warn((e as Error).message)
    } finally {
      wait(false)
    }
  }
  if (work && !report?.entries.length) return null
  const close = () => {
    if (!busy) {
      open(undefined)
      confirm(false)
      setTitle('')
      warn('')
    }
  }
  return (
    <section className="sky-agent-info" aria-label="Repositories">
      <Group justify="space-between">
        <h2>{work ? 'Code Changes' : 'Repositories'}</h2>
        {!work && (
          <Button
            variant="secondary"
            disabled={busy || !running}
            onClick={() => {
              warn('')
              open('connect')
            }}
          >
            Connect repository
          </Button>
        )}
      </Group>
      {!work && (
        <p>
          {running
            ? 'Share a copy of a GitHub repository. Review changes here or in Work before opening a draft pull request.'
            : 'Start the agent to connect a GitHub repository or review its changes.'}
        </p>
      )}
      {report?.entries.map((r) => (
        <div key={r.id}>
          <Group mt="md" justify="space-between">
            <div>
              <strong style={{ overflowWrap: 'anywhere' }}>{r.name}</strong>
              <Text size="sm">
                {r.branch} · {r.base.slice(0, 8)}
              </Text>
            </div>
            <Group gap="xs">
              <Button disabled={busy || !running} onClick={() => send({ action: 'review', id: r.id })}>
                Review diff
              </Button>
              {!work && (
                <Button variant="secondary" disabled={busy} onClick={() => open(r.id)}>
                  Disconnect
                </Button>
              )}
            </Group>
          </Group>
          <Text size="sm" style={{ overflowWrap: 'anywhere' }}>
            ~/code/{r.id}
          </Text>
          {Object.values(r.sent).map((s) => (
            <p key={s.branch}>
              <a
                style={{ color: 'var(--sky-accent)' }}
                href={'https://github.com/' + r.name + (s.number ? '/pull/' + s.number : '/tree/' + s.branch)}
                target="_blank"
                rel="noopener noreferrer"
              >
                {s.number ? 'Draft pull request #' + s.number : 'Check publication of ' + s.branch} ↗
              </a>
            </p>
          ))}
        </div>
      ))}
      {busy && !dialog && <p role="status">Checking changes…</p>}
      {error && !dialog && <p role="alert">{error}</p>}
      <Modal
        opened={!!dialog}
        onClose={close}
        size={dialog === 'review' ? 'xl' : 'lg'}
        centered
        title={
          dialog === 'connect'
            ? 'Connect a repository'
            : dialog === 'review'
              ? 'Review ' + selected?.name
              : 'Disconnect ' + selected?.name + '?'
        }
      >
        <Stack>
          {dialog === 'connect' ? (
            <>
              <Text>
                Sky uses the GitHub CLI on this computer to copy the default branch into {agent.name}’s VM. The agent
                can read and change the copy. Your GitHub credentials stay on this computer.
              </Text>
              <TextInput
                label="GitHub repository"
                placeholder="example/atlas"
                value={name}
                onChange={(e) => setName(e.currentTarget.value)}
                disabled={busy}
              />
              <Text size="sm">
                The copy persists after disconnection. Share only code this agent and its model providers may see.
              </Text>
              <Button
                variant="primary"
                loading={busy}
                disabled={!name.trim()}
                onClick={() => send({ action: 'connect', name })}
              >
                Share a copy
              </Button>
            </>
          ) : dialog === 'review' && review && selected ? (
            <>
              <Text>
                Changes since {selected.base.slice(0, 8)} on {selected.branch}. Check test results in the assignment
                report before publishing.
              </Text>
              <pre
                tabIndex={0}
                style={{
                  overflow: 'auto',
                  maxHeight: '45vh',
                  fontSize: 14,
                  background: 'var(--sky-side)',
                  padding: 16,
                  margin: 0,
                }}
              >
                {review.diff}
              </pre>
              {selected.sent[review.digest] ? (
                <Text>Already requested. Check {review.branch} on GitHub.</Text>
              ) : (
                <>
                  <TextInput
                    label="Pull request title"
                    value={title}
                    maxLength={160}
                    disabled={busy}
                    onChange={(e) => setTitle(e.currentTarget.value)}
                  />
                  <Checkbox
                    checked={approve}
                    disabled={busy}
                    onChange={(e) => confirm(e.currentTarget.checked)}
                    label={
                      'Push this diff to ' +
                      selected.name +
                      ' on ' +
                      review.branch +
                      ' and open a draft pull request against ' +
                      selected.branch +
                      '. This can trigger CI.'
                    }
                  />
                  <Button
                    variant="primary"
                    loading={busy}
                    disabled={!approve || !title.trim()}
                    onClick={() => send({ action: 'publish', id: review.id, review: review.digest, title })}
                  >
                    Publish draft pull request
                  </Button>
                </>
              )}
            </>
          ) : (
            selected && (
              <>
                <Text>
                  Sky will stop offering reviews and publication for this copy. Files stay in {agent.name}’s VM, and
                  existing pull requests remain open.
                </Text>
                <Button loading={busy} onClick={() => send({ action: 'disconnect', id: selected.id })}>
                  Disconnect repository
                </Button>
              </>
            )
          )}
          {error && <div role="alert">{error}</div>}
          <Button disabled={busy} variant="secondary" onClick={close}>
            Close
          </Button>
        </Stack>
      </Modal>
    </section>
  )
}
