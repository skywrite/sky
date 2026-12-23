import { Button, Group, PasswordInput, SegmentedControl, Select, Stack, Switch, TextInput } from '@mantine/core'
import { useMediaQuery } from '@mantine/hooks'
import { useState } from 'react'
import type { Account, Grant, Provider, Report as BrokerReport } from '#lib/agents/broker/protocol.ts'
import type { AgentSummary } from '#lib/agents/types.ts'
import { agentHref } from '../routes.ts'
import { ChipInput } from './ChipInput.tsx'
import { SettingsSheet } from './SettingsSheet.tsx'
import type { BrokerSend } from './useAgentSettingsData.ts'

const providerNames: Record<Provider, string> = { slack: 'Slack', gmail: 'Gmail', telegram: 'Telegram' }
const targetLabels: Record<Provider, string> = {
  slack: 'Slack channel IDs',
  gmail: 'Email addresses',
  telegram: 'Beeper chat IDs',
}
const targetPlaceholders: Record<Provider, string> = {
  slack: 'e.g. C01234567',
  gmail: 'e.g. releases@example.com',
  telegram: 'e.g. !room:beeper.local',
}
const sendLabels: Record<Grant['send'], string> = {
  off: 'Sending off',
  review: 'Ask in Work',
  allow: 'Auto-send',
}

function ConnectAccountSheet({
  opened,
  onClose,
  agent,
  send,
  busy,
}: {
  opened: boolean
  onClose: () => void
  agent: AgentSummary
  send: BrokerSend
  busy: boolean
}) {
  const [provider, setProvider] = useState<Provider>('slack')
  const [credential, setCredential] = useState('')
  const [personal, setPersonal] = useState(false)

  return (
    <SettingsSheet opened={opened} onClose={() => !busy && onClose()} title="Connect an Account">
      <Stack gap="md">
        <p className="sky-as-block-note" style={{ margin: 0 }}>
          Connecting gives {agent.name} no access until you save permissions. To reconnect, use the same identity.
        </p>
        <Select
          label="Service"
          data={Object.entries(providerNames).map(([value, label]) => ({ value, label }))}
          value={provider}
          allowDeselect={false}
          disabled={busy}
          onChange={(value) => {
            setCredential('')
            setProvider((value as Provider) || 'slack')
          }}
        />
        <Select
          label="Account owner"
          data={[
            { value: 'agent', label: agent.name },
            { value: 'personal', label: 'Me · delegate access' },
          ]}
          value={personal ? 'personal' : 'agent'}
          allowDeselect={false}
          disabled={busy}
          onChange={(value) => setPersonal(value === 'personal')}
        />
        {provider === 'slack' && (
          <PasswordInput
            label="Slack user token"
            description="Use a user token for this member with channel history and posting scopes. Never paste it in agent chat."
            value={credential}
            autoComplete="off"
            disabled={busy}
            onChange={(event) => setCredential(event.currentTarget.value)}
          />
        )}
        {provider === 'telegram' && (
          <TextInput
            label="Telegram account ID in Beeper"
            description="Connect Beeper Desktop on this Mac first."
            value={credential}
            disabled={busy}
            onChange={(event) => setCredential(event.currentTarget.value)}
          />
        )}
        <div className="sky-dialog-actions">
          <Button disabled={busy} onClick={onClose}>
            Cancel
          </Button>
          <Button
            variant="primary"
            loading={busy}
            disabled={busy || (provider !== 'gmail' && !credential.trim())}
            onClick={async () => {
              if (await send({ action: 'connect', provider, credential, personal })) {
                setCredential('')
                onClose()
              }
            }}
          >
            {provider === 'gmail' ? 'Connect with Google' : 'Verify and connect'}
          </Button>
        </div>
      </Stack>
    </SettingsSheet>
  )
}

function AccountPermissionsSheet({
  account,
  grant,
  agent,
  send,
  busy,
  onClose,
}: {
  account: Account
  grant?: Grant
  agent: AgentSummary
  send: BrokerSend
  busy: boolean
  onClose: () => void
}) {
  const [targets, setTargets] = useState<string[]>(grant?.targets ?? [])
  const [read, setRead] = useState(Boolean(grant?.read))
  const [deliver, setDeliver] = useState(Boolean(grant?.deliver))
  const [draft, setDraft] = useState(Boolean(grant?.draft))
  const [mode, setMode] = useState<Grant['send']>(grant?.send ?? 'off')
  const [confirmDisconnect, setConfirmDisconnect] = useState(false)
  const phone = useMediaQuery('(max-width: 650px)', undefined, { getInitialValueInEffect: false })
  const personal = account.home === 'owner'
  const title = `${providerNames[account.provider]} · ${account.label}`

  return (
    <SettingsSheet opened onClose={() => !busy && onClose()} title={title}>
      {confirmDisconnect ? (
        <Stack gap="md">
          <p className="sky-as-block-note" style={{ margin: 0 }}>
            This removes broker access for every agent using this identity. Existing messages and activity stay in
            place.
          </p>
          <div className="sky-dialog-actions">
            <Button disabled={busy} onClick={() => setConfirmDisconnect(false)}>
              Cancel
            </Button>
            <Button
              variant="danger"
              loading={busy}
              onClick={async () => {
                if (await send({ action: 'disconnect', account: account.id })) onClose()
              }}
            >
              Disconnect account
            </Button>
          </div>
        </Stack>
      ) : (
        <Stack gap="md">
          <ChipInput
            label={targetLabels[account.provider]}
            description="Add exact destinations and press Enter."
            placeholder={targetPlaceholders[account.provider]}
            values={targets}
            disabled={busy}
            onChange={setTargets}
          />
          <Switch
            label="Read recent messages"
            checked={read}
            disabled={busy}
            onChange={(event) => {
              const checked = event.currentTarget.checked
              setRead(checked)
              if (!checked) setDeliver(false)
            }}
          />
          {!personal && read && (
            <Switch
              label={'Save recent messages in ' + agent.name + '’s notebook'}
              description="Polls every three minutes. A busy conversation may have gaps."
              checked={deliver}
              disabled={busy}
              onChange={(event) => setDeliver(event.currentTarget.checked)}
            />
          )}
          <Switch
            label="Save private drafts on this Mac"
            checked={draft}
            disabled={busy}
            onChange={(event) => setDraft(event.currentTarget.checked)}
          />
          <div>
            <div className="sky-as-chip-label" style={{ marginBottom: 6 }}>
              Send as {account.label}
            </div>
            <SegmentedControl
              fullWidth
              orientation={phone ? 'vertical' : 'horizontal'}
              disabled={busy}
              value={mode}
              onChange={(value) => setMode(value as Grant['send'])}
              data={[
                { value: 'off', label: 'Disabled' },
                { value: 'review', label: 'Ask in Work' },
                { value: 'allow', label: 'Allow' },
              ]}
            />
            {mode === 'allow' && (
              <p className="sky-as-chip-desc" style={{ marginTop: 6 }}>
                {agent.name} can send to these destinations as {account.label} without asking you.
              </p>
            )}
          </div>
          <Group justify="space-between" mt="sm" wrap="wrap">
            <Group gap="xs">
              {grant && (
                <Button
                  size="sm"
                  disabled={busy}
                  onClick={async () => {
                    if (await send({ action: 'revoke', account: account.id, grant: grant.id })) onClose()
                  }}
                >
                  Revoke access
                </Button>
              )}
              <Button size="sm" variant="danger-quiet" disabled={busy} onClick={() => setConfirmDisconnect(true)}>
                Disconnect
              </Button>
            </Group>
            <Group gap="xs">
              <Button disabled={busy} onClick={onClose}>
                Cancel
              </Button>
              <Button
                variant="primary"
                loading={busy}
                disabled={busy || !targets.length}
                onClick={async () => {
                  if (
                    await send({
                      action: 'grant',
                      account: account.id,
                      previous: grant?.id ?? null,
                      access: { targets, read, draft, deliver, send: mode },
                    })
                  )
                    onClose()
                }}
              >
                Save access
              </Button>
            </Group>
          </Group>
        </Stack>
      )}
    </SettingsSheet>
  )
}

export function AccountsSettings({
  agent,
  report,
  error,
  notice,
  signInUrl,
  busy,
  send,
  reload,
  navigate,
}: {
  agent: AgentSummary
  report?: BrokerReport
  error: string
  notice: string
  signInUrl: string
  busy: boolean
  send: BrokerSend
  reload: () => void
  navigate: (to: string) => void
}) {
  const [connecting, setConnecting] = useState(false)
  const [editingAccountId, setEditingAccountId] = useState<string | null>(null)
  const editingAccount = report?.accounts.find((account) => account.id === editingAccountId)
  const editingGrant = editingAccount ? report?.grants.find((grant) => grant.account === editingAccount.id) : undefined

  return (
    <section className="sky-as-pane" aria-label="Accounts & Permissions">
      <div className="sky-as-pane-head">
        <div>
          <h2>Accounts &amp; Permissions</h2>
          <p>
            Connect {agent.name}’s own accounts or delegate limited access to yours. Credentials stay in your Mac
            Keychain.
          </p>
        </div>
        {report && (
          <Button variant="primary" disabled={busy} onClick={() => setConnecting(true)}>
            ＋ Connect account
          </Button>
        )}
      </div>

      {error && (
        <p role="alert">
          {error}{' '}
          {!report && (
            <Button size="sm" onClick={reload}>
              Retry
            </Button>
          )}
        </p>
      )}
      {notice && !signInUrl && <p role="status">{notice}</p>}
      {signInUrl && (
        <div className="sky-as-banner">
          <div className="sky-as-banner-copy">
            <strong>Complete Google sign-in on this Mac</strong>
            <p>Approve the mailbox permissions in Google, then return here to configure allowed correspondents.</p>
          </div>
          <Button variant="primary" size="sm" component="a" href={signInUrl} target="_blank" rel="noopener noreferrer">
            Continue to Google ↗
          </Button>
        </div>
      )}
      {!report && !error && <p role="status">Loading agent accounts…</p>}

      {report && (
        <>
          <div className="sky-as-block">
            <div className="sky-as-block-head">
              <span>Connected Accounts</span>
              <span className="sky-as-status">
                <span
                  className="sky-as-dot"
                  data-tone={report.settings.paused ? 'attention' : report.connected ? 'running' : 'stopped'}
                />
                {report.settings.paused ? 'Broker paused' : report.connected ? 'Broker connected' : 'Broker offline'}
              </span>
            </div>
            <div className="sky-as-block-pad">
              {!report.accounts.length ? (
                <p className="sky-as-block-note" style={{ marginBottom: 0 }}>
                  No accounts connected yet. Connect {agent.name}’s own account or delegate access to yours—you choose
                  which conversations to share.
                </p>
              ) : (
                report.accounts.map((account) => {
                  const grant = report.grants.find((item) => item.account === account.id)
                  const personal = account.home === 'owner'
                  return (
                    <div key={account.id} className="sky-as-set-row">
                      <div className="sky-as-set-txt">
                        <div className="sky-as-set-label">
                          <span>
                            {providerNames[account.provider]} · {account.label}
                          </span>
                          <span className="sky-as-chip">{personal ? 'Yours · delegated' : `${agent.name}’s`}</span>
                        </div>
                        <div className="sky-as-set-sub">
                          {grant ? grant.targets.join(', ') : 'Connected with no channel or recipient access yet.'}
                          {grant && (
                            <div className="sky-as-chips">
                              {grant.read && (
                                <span className="sky-as-chip" data-tone="blue">
                                  Read
                                </span>
                              )}
                              {grant.deliver && (
                                <span className="sky-as-chip" data-tone="blue">
                                  Sync to notebook
                                </span>
                              )}
                              {grant.draft && (
                                <span className="sky-as-chip" data-tone="green">
                                  Private drafts
                                </span>
                              )}
                              <span
                                className="sky-as-chip"
                                data-tone={
                                  grant.send === 'allow' ? 'amber' : grant.send === 'review' ? 'blue' : undefined
                                }
                              >
                                {sendLabels[grant.send]}
                              </span>
                            </div>
                          )}
                        </div>
                      </div>
                      <div className="sky-as-set-ctl">
                        <Button size="sm" onClick={() => setEditingAccountId(account.id)}>
                          Permissions
                        </Button>
                      </div>
                    </div>
                  )
                })
              )}
            </div>
          </div>

          <div className="sky-as-block">
            <div className="sky-as-block-head">Related Views</div>
            <div className="sky-as-block-pad">
              <div className="sky-as-set-row">
                <div className="sky-as-set-txt">
                  <div className="sky-as-set-label">Pending Approvals</div>
                  <div className="sky-as-set-sub">
                    Review queued sends and form submissions before anything leaves your Mac.
                  </div>
                </div>
                <div className="sky-as-set-ctl">
                  <Button size="sm" onClick={() => navigate(agentHref(agent.key, 'work'))}>
                    Approvals · {report.pending.length}
                  </Button>
                </div>
              </div>
              <div className="sky-as-set-row">
                <div className="sky-as-set-txt">
                  <div className="sky-as-set-label">Broker Activity</div>
                  <div className="sky-as-set-sub">
                    Inspect every message request, approval trace, and provider receipt.
                  </div>
                </div>
                <div className="sky-as-set-ctl">
                  <Button size="sm" onClick={() => navigate(agentHref(agent.key, 'activity'))}>
                    View activity
                  </Button>
                </div>
              </div>
            </div>
          </div>
        </>
      )}

      <ConnectAccountSheet
        opened={connecting}
        onClose={() => setConnecting(false)}
        agent={agent}
        send={send}
        busy={busy}
      />
      {editingAccount && (
        <AccountPermissionsSheet
          key={editingAccount.id + '-' + (editingGrant?.id ?? 'none')}
          account={editingAccount}
          grant={editingGrant}
          agent={agent}
          send={send}
          busy={busy}
          onClose={() => setEditingAccountId(null)}
        />
      )}
    </section>
  )
}
