import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { startLoopback } from '#lib/google/loopback.ts'
import { buildAuthUrl, exchangeCode, generatePkce, randomState } from '#lib/google/oauth.ts'
import { listAccountEmails, loadDefaultClient } from '#lib/google/tokens.ts'
import { readJson, writeJson } from '#lib/jobs/files.ts'
import { KeychainAccess } from '#lib/secrets/keychainAccess.ts'
import { KeychainSecretsProvider } from '#lib/secrets/KeychainSecretsProvider.ts'
import { AgentError, type AgentsHost } from '../host.ts'
import type { Binding } from '../software/connection.ts'
import type { Account, OwnerCommand } from './protocol.ts'
import { session, type Secret } from './providers.ts'
import { accountFacts, changed, directory, localOf, lockRegistry, logEvent, registry, saveRegistry } from './state.ts'

// These entries are deliberately absent from ordinary mailbox enumeration.
const service = 'sky-agent-messaging'
const vault = (owner: string) => new KeychainAccess(join(directory(owner), 'keychain'))
export async function openSession(owner: string, account: Account) {
  const raw = await vault(owner).get(service, account.id)
  if (!raw) throw new Error('Missing broker credential')
  const secret = JSON.parse(raw) as Secret
  if (secret.provider !== account.provider) throw new Error('Unexpected provider')
  const verified = await session(secret)
  if (verified.identity !== account.identity || verified.label !== account.label) throw new Error('Account changed')
  return verified
}
// A disconnected agent's Telegram history must not silently enter the personal
// Beeper capture. Only an explicit personal connection releases this reservation.
async function reserve(owner: string, accountID: string, personal: boolean) {
  const file = join(directory(owner), 'beeper-reserved.json')
  const ids = new Set((await readJson<string[]>(file)) ?? [])
  if (personal) ids.delete(accountID)
  else ids.add(accountID)
  await writeJson(file, [...ids])
}
export async function forget(owner: string, accounts: Account[], account: Account) {
  await vault(owner).mutate('delete', service, account.id)
  await saveRegistry(
    owner,
    accounts.filter((a) => a.id !== account.id),
  )
}
export async function connectAccount(
  host: AgentsHost,
  b: Binding,
  command: Extract<OwnerCommand, { action: 'connect' }>,
) {
  const { provider, personal, credential } = command
  const facts = { actor: 'owner', operation: 'connect', trace: randomUUID() } as const
  async function register(secret: Secret) {
    const { identity, label } = await session(secret)
    if (
      provider === 'gmail' &&
      !personal &&
      (await listAccountEmails(new KeychainSecretsProvider())).some(
        (email) => email.toLowerCase() === label.toLowerCase(),
      )
    )
      throw new AgentError(
        'This mailbox is already connected to your Sky. Choose personal delegation or a different mailbox.',
      )
    await host.withAgent(b.key, async (record) => {
      if (record.registration !== b.registration) throw new AgentError(changed)
      await lockRegistry(b.owner, async () => {
        const accounts = await registry(b.owner)
        const home = personal ? 'owner' : b.registration
        const prior = accounts.find(
          (a) =>
            a.provider === provider &&
            (a.identity === identity ||
              (secret.provider === 'telegram' && JSON.parse(a.identity)[0] === secret.accountID)),
        )
        if (prior && (prior.home !== home || prior.label !== label || prior.identity !== identity))
          throw new AgentError('This identity already belongs to another connection. Disconnect it there first.')
        const item: Account = { id: prior?.id ?? randomUUID(), provider, identity, label, home }
        const link = { ...facts, account: accountFacts(item) }
        await logEvent(localOf(b), 'policy', 'started', 'Connecting ' + provider + ' · ' + label, undefined, link)
        await vault(b.owner).mutate('set', service, item.id, JSON.stringify(secret))
        if (secret.provider === 'telegram') await reserve(b.owner, secret.accountID, personal)
        if (!prior) await saveRegistry(b.owner, [...accounts, item])
        await logEvent(
          localOf(b),
          'policy',
          'complete',
          (prior ? 'Reconnected ' : 'Connected ') + provider + ' · ' + label + (personal ? ' · personal' : ' · agent'),
          undefined,
          { ...link, evidence: 'confirmed' },
        )
      })
    })
  }
  if (provider !== 'gmail') {
    await register(provider === 'slack' ? { provider, token: credential } : { provider, accountID: credential })
    return
  }
  const current = await loadDefaultClient(new KeychainSecretsProvider())
  if (!current) throw new AgentError('Set up a Google OAuth client in Settings → Connections first.')
  const state = randomState()
  const { verifier, challenge } = await generatePkce()
  const loopback = await startLoopback(state)
  const { redirectUri } = loopback
  const client = current.client
  const url = buildAuthUrl({
    clientId: client.clientId,
    state,
    redirectUri,
    challenge,
    scopes: [
      'openid',
      'email',
      'https://www.googleapis.com/auth/gmail.readonly',
      'https://www.googleapis.com/auth/gmail.send',
    ],
  })
  void loopback
    .waitForCode({ timeoutMs: 180000 })
    .then(async (code) => {
      const tokens = await exchangeCode({ code, client, redirectUri, verifier })
      if (!tokens.refresh_token) throw new Error('Missing refresh token')
      await register({ provider, client, refresh: tokens.refresh_token })
    })
    .catch(async (error) => {
      await host
        .withAgent(b.key, async (current) => {
          if (current.registration === b.registration)
            await logEvent(
              localOf(b),
              'policy',
              'failed',
              error instanceof AgentError
                ? error.message
                : 'Gmail connection failed. Check the selected account and grant access again.',
              undefined,
              facts,
            )
        })
        .catch(() => {})
    })
    .finally(() => loopback.close())
  return url
}
