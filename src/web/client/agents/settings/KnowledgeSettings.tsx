import { Button, Checkbox, Stack, Text, TextInput } from '@mantine/core'
import { useState } from 'react'
import type { RepositoryAction, RepositoryReport } from '#lib/agents/repositories.ts'
import type { AgentSummary } from '#lib/agents/types.ts'
import type { Summary as CollectionSummary } from '../../../../service/handler/collections/types.ts'
import { sharing, view as collectionHref } from '../../collections/api.ts'
import { DatasetResources } from '../../datasets/DatasetResources.tsx'
import { CalendarList } from '../../settings/CalendarList.tsx'
import { LinkedFolders } from '../LinkedFolders.tsx'
import { OwnerNotebookSettings } from './OwnerNotebookSettings.tsx'
import { SettingsSheet } from './SettingsSheet.tsx'
import type { useBrokerData, WithoutRegistration } from './useAgentSettingsData.ts'

export function KnowledgeSettings({
  agent,
  broker,
  ready,
  collections,
  collectionsLoaded,
  collectionsError,
  repositories,
  repositoriesError,
  repositoriesBusy,
  sendRepository,
  clearRepositoryError,
  navigate,
  onToast,
}: {
  agent: AgentSummary
  broker: ReturnType<typeof useBrokerData>
  ready: boolean
  collections: CollectionSummary[]
  collectionsLoaded: boolean
  collectionsError: string
  repositories?: RepositoryReport
  repositoriesError: string
  repositoriesBusy: boolean
  sendRepository: (input: WithoutRegistration<RepositoryAction>) => Promise<RepositoryReport | undefined>
  clearRepositoryError: () => void
  navigate: (to: string) => void
  onToast: (message: string) => void
}) {
  const [dialog, setDialog] = useState<string>()
  const [repoName, setRepoName] = useState('')
  const [prTitle, setPrTitle] = useState('')
  const [approved, setApproved] = useState(false)

  const review = repositories?.review
  const selected = repositories?.entries.find((entry) => entry.id === (dialog === 'review' ? review?.id : dialog))

  const close = () => {
    if (repositoriesBusy) return
    setDialog(undefined)
    setApproved(false)
    setPrTitle('')
    clearRepositoryError()
  }

  async function runRepoAction(input: WithoutRegistration<RepositoryAction>, toastText?: string) {
    const next = await sendRepository(input)
    if (!next) return
    setApproved(false)
    setPrTitle('')
    setRepoName('')
    if (next.review) {
      setDialog('review')
    } else {
      setDialog(undefined)
      if (toastText) onToast(toastText)
    }
  }

  return (
    <section className="sky-as-pane" aria-label="Resources">
      <div className="sky-as-pane-head">
        <div>
          <h2>Resources</h2>
          <p>Choose what {agent.name} can read and which resources it can use.</p>
        </div>
      </div>

      <OwnerNotebookSettings name={agent.name} broker={broker} />
      <LinkedFolders key={agent.registration} agent={agent} />
      <section className="sky-as-block" aria-label="Datasets">
        <div className="sky-as-block-head">Datasets</div>
        <div className="sky-as-block-pad">
          <DatasetResources key={agent.registration} agent={agent} navigate={navigate} />
        </div>
      </section>
      <section className="sky-as-block" aria-label="Calendars">
        <div className="sky-as-block-head">Calendars</div>
        <div className="sky-as-block-pad">
          <CalendarList key={agent.registration} agent={agent} navigate={navigate} />
        </div>
      </section>
      <div className="sky-as-block" aria-label="Collections">
        <div className="sky-as-block-head">
          <span>Shared Collections</span>
          <Button
            size="sm"
            variant="primary-quiet"
            onClick={() => navigate(sharing() + '?agent=' + encodeURIComponent(agent.key))}
          >
            ＋ Share collections
          </Button>
        </div>
        <div className="sky-as-block-pad">
          <p className="sky-as-block-note">
            Shared excerpts sync read-only into {agent.name}’s notebook. Your original documents stay untouched.
          </p>
          {collectionsError && <p role="alert">{collectionsError}</p>}
          {!collectionsLoaded && !collectionsError && <p role="status">Loading collections…</p>}
          {collectionsLoaded && !collections.length && (
            <p className="sky-as-block-note" style={{ marginBottom: 0 }}>
              No collections shared yet.
            </p>
          )}
          {collections.map((collection) => {
            const accessStatus = collection.access.find((grant) => grant.agent === agent.key)?.status
            return (
              <div key={collection.id} className="sky-as-set-row">
                <div className="sky-as-set-txt">
                  <div className="sky-as-set-label">{collection.name}</div>
                </div>
                <div className="sky-as-set-ctl">
                  <span className="sky-as-chip" data-tone={accessStatus === 'Active' ? 'green' : undefined}>
                    {accessStatus ?? 'Waiting for sync'}
                  </span>
                  <Button size="sm" onClick={() => navigate(collectionHref(collection.id))}>
                    Inspect
                  </Button>
                </div>
              </div>
            )
          })}
        </div>
      </div>

      <div className="sky-as-block" aria-label="Repositories">
        <div className="sky-as-block-head">
          <span>Repositories</span>
          <Button
            size="sm"
            disabled={repositoriesBusy || !ready}
            onClick={() => {
              clearRepositoryError()
              setDialog('connect')
            }}
          >
            ＋ Connect repository
          </Button>
        </div>
        <div className="sky-as-block-pad">
          <p className="sky-as-block-note">
            {ready
              ? 'Share a copy of a GitHub repository using your local GitHub CLI. Review changes here or in Work before opening a draft pull request.'
              : 'Start the agent to connect a GitHub repository or review its changes.'}
          </p>
          {repositoriesBusy && !dialog && <p role="status">Checking changes…</p>}
          {repositoriesError && !dialog && <p role="alert">{repositoriesError}</p>}
          {repositories && !repositories.entries.length && (
            <p className="sky-as-block-note" style={{ marginBottom: 0 }}>
              No repositories connected yet.
            </p>
          )}
          {repositories?.entries.map((entry) => (
            <div key={entry.id} className="sky-as-set-row">
              <div className="sky-as-set-txt">
                <div className="sky-as-set-label">
                  <span>{entry.name}</span>
                  <code className="sky-as-code">
                    {entry.branch} · {entry.base.slice(0, 8)}
                  </code>
                </div>
                <div className="sky-as-set-sub">
                  VM path <code className="sky-as-code">~/code/{entry.id}</code>
                  {Object.values(entry.sent).map((sent) => (
                    <span key={sent.branch}>
                      {' · '}
                      <a
                        className="sky-as-ext-link"
                        href={
                          'https://github.com/' +
                          entry.name +
                          (sent.number ? '/pull/' + sent.number : '/tree/' + sent.branch)
                        }
                        target="_blank"
                        rel="noopener noreferrer"
                      >
                        {sent.number ? 'Draft pull request #' + sent.number : 'Check publication of ' + sent.branch} ↗
                      </a>
                    </span>
                  ))}
                </div>
              </div>
              <div className="sky-as-set-ctl">
                <Button
                  size="sm"
                  disabled={repositoriesBusy || !ready}
                  onClick={() => void runRepoAction({ action: 'review', id: entry.id })}
                >
                  Review diff
                </Button>
                <Button
                  size="sm"
                  variant="danger-quiet"
                  disabled={repositoriesBusy}
                  onClick={() => setDialog(entry.id)}
                >
                  Disconnect
                </Button>
              </div>
            </div>
          ))}
        </div>
      </div>

      <SettingsSheet
        opened={Boolean(dialog)}
        onClose={close}
        size={dialog === 'review' ? 'xl' : 'lg'}
        title={
          dialog === 'connect'
            ? 'Connect a Repository'
            : dialog === 'review'
              ? 'Review ' + (selected?.name ?? '')
              : 'Disconnect ' + (selected?.name ?? '') + '?'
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
                value={repoName}
                onChange={(event) => setRepoName(event.currentTarget.value)}
                disabled={repositoriesBusy}
              />
              <Text size="sm" c="dimmed">
                The copy persists after disconnection. Share only code this agent and its model providers may see.
              </Text>
              {repositoriesError && <div role="alert">{repositoriesError}</div>}
              <div className="sky-dialog-actions">
                <Button disabled={repositoriesBusy} onClick={close}>
                  Cancel
                </Button>
                <Button
                  variant="primary"
                  loading={repositoriesBusy}
                  disabled={!repoName.trim()}
                  onClick={() => void runRepoAction({ action: 'connect', name: repoName }, 'Shared repository copy.')}
                >
                  Share a copy
                </Button>
              </div>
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
                  borderRadius: 'var(--mantine-radius-md)',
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
                    value={prTitle}
                    maxLength={160}
                    disabled={repositoriesBusy}
                    onChange={(event) => setPrTitle(event.currentTarget.value)}
                  />
                  <Checkbox
                    checked={approved}
                    disabled={repositoriesBusy}
                    onChange={(event) => setApproved(event.currentTarget.checked)}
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
                </>
              )}
              {repositoriesError && <div role="alert">{repositoriesError}</div>}
              <div className="sky-dialog-actions">
                <Button disabled={repositoriesBusy} onClick={close}>
                  Close
                </Button>
                {!selected.sent[review.digest] && (
                  <Button
                    variant="primary"
                    loading={repositoriesBusy}
                    disabled={!approved || !prTitle.trim()}
                    onClick={() =>
                      void runRepoAction(
                        { action: 'publish', id: review.id, review: review.digest, title: prTitle },
                        'Draft pull request requested.',
                      )
                    }
                  >
                    Publish draft pull request
                  </Button>
                )}
              </div>
            </>
          ) : (
            selected && (
              <>
                <Text>
                  Sky will stop offering reviews and publication for this copy. Files stay in {agent.name}’s VM, and
                  existing pull requests remain open.
                </Text>
                {repositoriesError && <div role="alert">{repositoriesError}</div>}
                <div className="sky-dialog-actions">
                  <Button disabled={repositoriesBusy} onClick={close}>
                    Cancel
                  </Button>
                  <Button
                    variant="danger"
                    loading={repositoriesBusy}
                    onClick={() =>
                      void runRepoAction({ action: 'disconnect', id: selected.id }, 'Disconnected repository.')
                    }
                  >
                    Disconnect repository
                  </Button>
                </div>
              </>
            )
          )}
        </Stack>
      </SettingsSheet>
    </section>
  )
}
