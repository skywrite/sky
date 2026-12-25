import { Button, NumberInput, Switch } from '@mantine/core'
import { useState } from 'react'
import type { InferenceSettings } from '#lib/agents/inference/manager.ts'
import type { AgentSummary } from '#lib/agents/types.ts'

export function ModelsSettings({
  agent,
  ready,
  notebook,
  status,
  error,
  saveError,
  saving,
  save,
  reload,
}: {
  agent: AgentSummary
  ready: boolean
  notebook?: string
  status?: InferenceSettings
  error: string
  saveError: string
  saving: boolean
  save: (
    update: { enabled: boolean; dailyRequests?: number; dailyImages?: number; openRouterMaxPrice?: number },
    toastText?: string,
  ) => Promise<boolean>
  reload: () => void
}) {
  const [requests, setRequests] = useState<string | number>()
  const [images, setImages] = useState<string | number>()
  const [price, setPrice] = useState<string | number>()

  const currentRequests = requests ?? status?.dailyRequests ?? ''
  const currentImages = images ?? status?.dailyImages ?? ''
  const currentPrice = price ?? status?.openRouterMaxPrice ?? ''

  const requestsError =
    currentRequests !== '' &&
    (typeof currentRequests !== 'number' ||
      !Number.isInteger(currentRequests) ||
      currentRequests < 1 ||
      currentRequests > 10000)
      ? 'Enter a whole number between 1 and 10,000, or leave blank.'
      : undefined

  const imagesError =
    currentImages !== '' &&
    (typeof currentImages !== 'number' || !Number.isInteger(currentImages) || currentImages < 0 || currentImages > 100)
      ? 'Enter a whole number between 0 and 100, or leave blank.'
      : undefined

  const priceError =
    currentPrice !== '' && (typeof currentPrice !== 'number' || currentPrice < 0 || currentPrice > 1000)
      ? 'Enter a price between $0 and $1,000, or leave blank.'
      : undefined

  const invalid = Boolean(requestsError || imagesError || priceError)
  const dirty =
    currentRequests !== (status?.dailyRequests ?? '') ||
    currentImages !== (status?.dailyImages ?? '') ||
    currentPrice !== (status?.openRouterMaxPrice ?? '')

  const reqPct =
    status && status.dailyRequests !== undefined
      ? Math.min(100, Math.round((status.usage.requests / Math.max(1, status.dailyRequests)) * 100))
      : undefined
  const imgPct =
    status && status.dailyImages !== undefined
      ? Math.min(100, Math.round((status.usage.images / Math.max(1, status.dailyImages)) * 100))
      : undefined

  async function commit(enabled: boolean, toastText: string) {
    if (!status || saving || invalid) return
    const ok = await save(
      {
        enabled,
        dailyRequests: currentRequests === '' ? undefined : Number(currentRequests),
        dailyImages: currentImages === '' ? undefined : Number(currentImages),
        openRouterMaxPrice: currentPrice === '' ? undefined : Number(currentPrice),
      },
      toastText,
    )
    if (ok) {
      setRequests(undefined)
      setImages(undefined)
      setPrice(undefined)
    }
  }

  return (
    <section className="sky-as-pane" aria-label="AI & Shared Models">
      <div className="sky-as-pane-head">
        <div>
          <h2>AI &amp; Shared Models</h2>
          <p>
            Let {agent.name} use your AI providers for reasoning, images, and transcription through a private relay,
            with optional daily limits.
          </p>
        </div>
      </div>

      {error && (
        <p role="alert">
          {error}{' '}
          <Button size="sm" onClick={reload}>
            Retry
          </Button>
        </p>
      )}
      {!status && !error && <p role="status">Loading shared model settings…</p>}

      {status && (
        <>
          <div className="sky-as-block">
            <div className="sky-as-block-head">
              <span>Shared Provider Access</span>
              <Switch
                aria-label="Use my connections"
                checked={status.enabled}
                disabled={saving || invalid}
                onChange={(event) =>
                  void commit(
                    event.currentTarget.checked,
                    event.currentTarget.checked ? 'Shared models turned on.' : 'Shared models turned off.',
                  )
                }
              />
            </div>
            <div className="sky-as-block-pad">
              <p className="sky-as-block-note">
                Your Sky keeps the API keys on this computer. Provider charges apply; leave limits blank for unlimited
                use. Token checks do not count toward limits.
              </p>

              <div className="sky-as-usage-strip" aria-live="polite">
                <div>
                  <div className="sky-as-usage-top">
                    <span>Requests today</span>
                    <strong>
                      {status.dailyRequests !== undefined
                        ? `${status.usage.requests} / ${status.dailyRequests}`
                        : status.usage.requests}
                    </strong>
                  </div>
                  {reqPct !== undefined ? (
                    <div className="sky-as-bar">
                      <div className="sky-as-bar-fill" style={{ width: `${reqPct}%` }} />
                    </div>
                  ) : (
                    <div className="sky-as-usage-meta">Unlimited</div>
                  )}
                </div>
                <div>
                  <div className="sky-as-usage-top">
                    <span>Images today</span>
                    <strong>
                      {status.dailyImages !== undefined
                        ? `${status.usage.images} / ${status.dailyImages}`
                        : status.usage.images}
                    </strong>
                  </div>
                  {imgPct !== undefined ? (
                    <div className="sky-as-bar">
                      <div className="sky-as-bar-fill" style={{ width: `${imgPct}%` }} />
                    </div>
                  ) : (
                    <div className="sky-as-usage-meta">Unlimited</div>
                  )}
                </div>
                <div>
                  <div className="sky-as-usage-top">
                    <span>Relay status</span>
                    <strong>{status.enabled ? (status.connected ? 'Connected' : 'Waiting') : 'Off'}</strong>
                  </div>
                  <div className="sky-as-usage-meta">Resets daily ({agent.timezone})</div>
                </div>
              </div>

              <div className="sky-as-grid-3">
                <NumberInput
                  label="Requests per day"
                  description="Optional cap (1 – 10,000)"
                  placeholder="Unlimited"
                  min={1}
                  max={10000}
                  allowDecimal={false}
                  value={currentRequests}
                  error={requestsError}
                  disabled={saving}
                  onChange={setRequests}
                />
                <NumberInput
                  label="Images per day"
                  description="Optional cap (0 – 100)"
                  placeholder="Unlimited"
                  min={0}
                  max={100}
                  allowDecimal={false}
                  value={currentImages}
                  error={imagesError}
                  disabled={saving}
                  onChange={setImages}
                />
                <NumberInput
                  label="OpenRouter $ per 1M tokens"
                  description="Optional input & output cap"
                  min={0}
                  max={1000}
                  placeholder="No price ceiling"
                  value={currentPrice}
                  error={priceError}
                  disabled={saving}
                  onChange={setPrice}
                />
              </div>

              <p className="sky-as-block-note" style={{ marginTop: 12, marginBottom: 0 }}>
                Set a total credit limit on your OpenRouter key to cap spending across everyone sharing it.
              </p>

              {agent.hasCredentialBindings && (
                <p className="sky-as-block-note" style={{ marginTop: 12, marginBottom: 0 }}>
                  This VM also has separate SmolVM credentials. Turning off sharing or changing these limits won’t
                  restrict requests made with them.
                  {ready && agent.removeCredentials && (
                    <>
                      {' '}
                      If the VM goes down, Sky can’t start it again until you remove them in a terminal:
                      <code className="sky-agent-command">{agent.removeCredentials}</code>
                    </>
                  )}
                </p>
              )}
            </div>
          </div>

          <div className="sky-as-block">
            <div className="sky-as-block-head">Agent Model Assignments</div>
            <div className="sky-as-block-pad">
              <div className="sky-as-set-row">
                <div className="sky-as-set-txt">
                  <div className="sky-as-set-label">Coding &amp; Reasoning Models</div>
                  <div className="sky-as-set-sub">
                    Agent coding can use its own model preset while assignment supervision and Heartbeat follow
                    Reasoning.
                  </div>
                </div>
                <div className="sky-as-set-ctl">
                  {ready && notebook ? (
                    <Button
                      size="sm"
                      component="a"
                      href={notebook + 'settings/ai/models/tasks/agent-coding'}
                      target="_blank"
                      rel="noopener noreferrer"
                    >
                      Choose coding model ↗
                    </Button>
                  ) : (
                    <span className="sky-as-usage-meta">Choose in the agent’s notebook</span>
                  )}
                </div>
              </div>
            </div>
          </div>

          {saveError && <p role="alert">{saveError}</p>}

          <div className="sky-as-savebar">
            <span className="sky-as-savebar-status" data-dirty={dirty || undefined}>
              {dirty ? 'Unsaved limit changes' : 'Model limits are up to date.'}
            </span>
            <Button
              variant="primary"
              loading={saving}
              disabled={!dirty || invalid || saving}
              onClick={() => void commit(status.enabled, 'Saved model limits.')}
            >
              Save limits
            </Button>
          </div>
        </>
      )}
    </section>
  )
}
