import { z } from 'zod'
import { accountIdentity, BeeperClient } from '#lib/beeper/client.ts'
import { loadBeeperGrant } from '#lib/beeper/secrets.ts'
import { GMAIL_API_URL, parseRecipients } from '#lib/google/gmail.ts'
import { buildMimeMessage } from '#lib/google/mime.ts'
import { GOOGLE_USERINFO_URL, refreshAccessToken, type OAuthClient } from '#lib/google/oauth.ts'
import { KeychainSecretsProvider } from '#lib/secrets/KeychainSecretsProvider.ts'
import { AgentError } from '../host.ts'
import type { Account, Action, Message, Provider } from './protocol.ts'

export type Secret =
  | { provider: 'slack'; token: string }
  | { provider: 'gmail'; client: OAuthClient; refresh: string }
  | { provider: 'telegram'; accountID: string }
type Read = Extract<Action, { op: 'read' }>
type Send = Extract<Action, { op: 'send' }>
export type Session = Pick<Account, 'identity' | 'label'> & {
  read(input: Read): Promise<Message[]>
  send(input: Send, check: () => Promise<void>): Promise<string>
}
const pathId = /^[a-zA-Z0-9_!:@.$=+-]{1,200}$/
export function validTarget(provider: Provider, target: string) {
  if (provider === 'gmail') return z.email().safeParse(target).success
  if (provider === 'slack') return /^[CGD][A-Z0-9]{5,}$/.test(target)
  return pathId.test(target) && target !== '.' && target !== '..'
}

async function call(url: string, token: string, body?: unknown) {
  const response = await fetch(url, {
    method: body ? 'POST' : 'GET',
    headers: {
      Authorization: 'Bearer ' + token,
      ...(body ? { 'Content-Type': 'application/json' } : {}),
    },
    redirect: 'error',
    signal: AbortSignal.timeout(15000),
    body: body ? JSON.stringify(body) : undefined,
  })
  if (!response.ok) throw new Error('Provider refused request')
  return response.json()
}

async function slack(token: string): Promise<Session> {
  if (!/^xoxp-[\w-]+$/.test(token)) throw new AgentError('Use a Slack user token for the account you want to connect.')
  const api = (method: string, params?: unknown) => call('https://slack.com/api/' + method, token, params)
  const who = z
    .object({
      ok: z.literal(true),
      user: z.string(),
      team: z.string(),
      team_id: z.string().min(1),
      user_id: z.string().min(1),
    })
    .parse(await api('auth.test'))
  return {
    identity: who.team_id + '/' + who.user_id,
    label: who.user + ' · ' + who.team,
    async read({ target, thread }) {
      const params = new URLSearchParams({ channel: target, limit: '15', ...(thread && { ts: thread }) })
      const result = await api((thread ? 'conversations.replies' : 'conversations.history') + '?' + params)
      return z
        .object({
          ok: z.literal(true),
          messages: z.array(
            z.object({
              user: z.string().optional(),
              text: z.string(),
              ts: z.string(),
              thread_ts: z.string().optional(),
            }),
          ),
        })
        .parse(result)
        .messages.map((m) => ({ id: m.ts, thread: m.thread_ts ?? m.ts, from: m.user ?? 'Slack', text: m.text }))
    },
    async send({ target, text, replyTo }, check) {
      await check()
      const receipt = z.object({ ok: z.literal(true), channel: z.literal(target), ts: z.string() }).parse(
        await api('chat.postMessage', {
          channel: target,
          text,
          mrkdwn: false,
          unfurl_links: false,
          unfurl_media: false,
          thread_ts: replyTo,
        }),
      )
      return receipt.ts
    },
  }
}
type GmailPart = {
  mimeType: string
  body?: { data?: string }
  parts?: GmailPart[]
}
const gmailPart: z.ZodType<GmailPart> = z.lazy(() =>
  z.object({
    mimeType: z.string(),
    body: z.object({ data: z.string().optional() }).optional(),
    parts: z.array(gmailPart).optional(),
  }),
)
const gmailItem = z.object({
  id: z.string(),
  threadId: z.string(),
  snippet: z.string().optional(),
  payload: z.object({
    mimeType: z.string(),
    body: z.object({ data: z.string().optional() }).optional(),
    headers: z.array(z.object({ name: z.string(), value: z.string() })),
    parts: z.array(gmailPart).optional(),
  }),
})

function extractPlainText(node: GmailPart, depth = 0): string | undefined {
  if (depth > 12) return undefined
  const mime = node.mimeType.toLowerCase()
  if ((mime === 'text/plain' || mime.startsWith('text/plain;')) && node.body?.data) {
    return Buffer.from(node.body.data, 'base64url').toString('utf8')
  }
  for (const child of node.parts ?? []) {
    const found = extractPlainText(child, depth + 1)
    if (found !== undefined) return found
  }
  return undefined
}

function safeRecipients(value: string | undefined): string[] | undefined {
  if (!value?.trim()) return []
  try {
    return parseRecipients(value)
      .map((r) => r.address?.toLowerCase())
      .filter((a): a is string => Boolean(a))
  } catch {
    return undefined
  }
}

async function gmail(secret: Extract<Secret, { provider: 'gmail' }>): Promise<Session> {
  const token = (
    await refreshAccessToken({
      client: secret.client,
      refreshToken: secret.refresh,
      fetchFn: Object.assign(
        (url: Parameters<typeof fetch>[0], init?: RequestInit) =>
          fetch(url, { ...init, redirect: 'error', signal: AbortSignal.timeout(15000) }),
        { preconnect: fetch.preconnect },
      ),
    })
  ).access_token
  const identity = z
    .object({ sub: z.string().min(1), email: z.email(), email_verified: z.literal(true) })
    .parse(await call(GOOGLE_USERINFO_URL, token))
  const api = (path: string, body?: unknown) => call(GMAIL_API_URL + path, token, body)
  const { emailAddress } = z.object({ emailAddress: z.email() }).parse(await api('/profile'))
  if (emailAddress.toLowerCase() !== identity.email.toLowerCase()) throw new Error('Mailbox mismatch')
  const selfLower = emailAddress.toLowerCase()
  async function original(id: string, target: string) {
    if (!/^[a-f0-9]{1,40}$/i.test(id)) throw new Error('Invalid message ID')
    const item = gmailItem.parse(await api('/messages/' + id + '?format=full'))
    const header = (key: string) => item.payload.headers.find((h) => h.name.toLowerCase() === key)?.value
    const senders = safeRecipients(header('from'))
    if (!senders || senders.length !== 1) return
    const senderAddr = senders[0]
    const targetLower = target.toLowerCase()
    const allowed = new Set([targetLower, selfLower])
    const toAddrs = safeRecipients(header('to'))
    const ccAddrs = safeRecipients(header('cc'))
    const bccAddrs = safeRecipients(header('bcc'))
    if (!toAddrs || !ccAddrs || !bccAddrs) return
    const participantsValid = [...toAddrs, ...ccAddrs, ...bccAddrs].every((addr) => allowed.has(addr))
    const isInbound = senderAddr === targetLower && participantsValid
    const isOutbound = senderAddr === selfLower && toAddrs.includes(targetLower) && participantsValid
    if (!isInbound && !isOutbound) return
    const text = extractPlainText(item.payload) ?? item.snippet ?? ''
    return {
      id: item.id,
      from: isInbound ? target : emailAddress,
      thread: item.threadId,
      subject: header('subject'),
      messageID: header('message-id'),
      text,
    }
  }
  return {
    identity: identity.sub,
    label: emailAddress,
    async read({ target, thread }) {
      const params = new URLSearchParams({ q: '(from:' + target + ' OR to:' + target + ')', maxResults: '15' })
      const ids = z
        .object({ messages: z.array(z.object({ id: z.string() })).optional() })
        .parse(await api('/messages?' + params))
      const found = await Promise.all((ids.messages ?? []).map((m) => original(m.id, target)))
      return found.flatMap((m) =>
        m && (!thread || m.thread === thread)
          ? [{ id: m.id, thread: m.thread, subject: m.subject, from: m.from, text: m.text }]
          : [],
      )
    },
    async send({ target, text, subject, replyTo }, check) {
      const prior = replyTo ? await original(replyTo, target) : undefined
      if (replyTo && (!prior?.messageID || !/^<[^<>\s]+>$/.test(prior.messageID)))
        throw new Error('Reply no longer available')
      const escaped = text
        .replaceAll('&', '&amp;')
        .replaceAll('<', '&lt;')
        .replaceAll('>', '&gt;')
        .replaceAll('\n', '<br>')
      const mime = buildMimeMessage({
        from: { address: emailAddress },
        to: [{ address: target }],
        subject: subject ?? prior?.subject,
        html: escaped,
        inReplyTo: prior?.messageID,
        references: prior?.messageID,
      })
      await check()
      return z
        .object({ id: z.string() })
        .parse(await api('/messages/send', { raw: Buffer.from(mime).toString('base64url'), threadId: prior?.thread }))
        .id
    },
  }
}

async function telegram(accountID: string): Promise<Session> {
  const grant = await loadBeeperGrant(new KeychainSecretsProvider())
  if (!grant) throw new AgentError('Connect Beeper Desktop under Settings → Connections first.')
  const client = new BeeperClient(grant.token)
  const account = (await client.brokerAccounts()).find(
    (a) => a.accountID === accountID && a.network?.toLowerCase() === 'telegram',
  )
  if (!account?.user?.id) throw new AgentError('Choose the exact Telegram account ID in Beeper and reconnect it.')
  async function check(target: string) {
    const chat = await client.chat(target)
    if (chat.id !== target || chat.accountID !== accountID) throw new Error('Wrong Telegram chat')
  }
  return {
    label: accountIdentity(account),
    identity: JSON.stringify([accountID, account.user.id]),
    async read({ target, thread }) {
      await check(target)
      return (await client.messages(target)).items
        .filter(
          (m) =>
            m.accountID === accountID &&
            m.chatID === target &&
            !m.isDeleted &&
            !m.isHidden &&
            (!thread || thread === m.id || thread === m.linkedMessageID),
        )
        .map((m) => ({
          id: m.id,
          from: m.senderName ?? m.senderID,
          text: m.text ?? '',
          thread: m.linkedMessageID ?? m.id,
        }))
    },
    async send({ target, text, replyTo }, recheck) {
      await check(target)
      await recheck()
      const result = await client.sendMessage(target, { text, replyToMessageID: replyTo })
      if (result.chatID !== target) throw new Error('Unconfirmed delivery')
      return result.pendingMessageID
    },
  }
}

export async function session(secret: Secret) {
  if (secret.provider === 'slack') return slack(secret.token)
  if (secret.provider === 'gmail') return gmail(secret)
  return telegram(secret.accountID)
}
