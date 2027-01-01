import { homedir } from 'node:os'
import process from 'node:process'
import { z } from 'zod'
import { withCodexServer, type CodexRpc } from '#lib/coding/codexServer.ts'
import { installed } from '#lib/coding/herdr.ts'
import { isolatedWorkerEnv } from '#lib/jobs/mod.ts'
import { runExecutable } from '#lib/sys/executable.ts'
import { cachedCodex, codexBinary, CodexInstallError } from '../terminal/codexInstall.ts'

const credentials = z.object({ authMethod: z.literal('chatgpt'), authToken: z.string().min(1).nullish() })
const accounts = z.object({
  sessions: z.array(z.object({ isActive: z.boolean(), selectedWorkspaceAccountId: z.string().nullable() })),
})

const flags = ['-c', 'model_provider="openai"']
type Mode = 'check' | 'request' | 'refresh'
async function session({ call }: CodexRpc, mode: Mode) {
  const result = credentials.safeParse(
    await call('getAuthStatus', { includeToken: mode !== 'check', refreshToken: mode === 'refresh' }),
  )
  // Probe the workspace protocol before starting a browser flow with an older client.
  if (!result.success && mode !== 'check') return
  const active = accounts.parse(await call('accountSession/list', { refreshWorkspaceMetadata: false }))
  if (!result.success) return
  const account = active.sessions.find((session) => session.isActive)?.selectedWorkspaceAccountId
  if (account) return { token: result.data.authToken, account }
}

// The CLI owns login storage and refresh. Reading status and serving the VM must never install
// software or launch a browser. Only an owner clicking Connect can do either.
const localBinary = async () => cachedCodex('darwin') ?? (await installed('codex'))
async function login(mode: Mode, signal: AbortSignal, binary?: string) {
  const executable = binary ?? (await localBinary())
  if (!executable) return
  return withCodexServer(
    executable,
    homedir(),
    isolatedWorkerEnv(),
    flags,
    AbortSignal.any([signal, AbortSignal.timeout(30_000)]),
    (rpc) => session(rpc, mode),
  )
}

export async function codexSignedIn(signal: AbortSignal) {
  return !!(await login('check', signal).catch(() => undefined))
}

export async function signIn(refresh: boolean, signal: AbortSignal) {
  const active = await login(refresh ? 'refresh' : 'request', signal)
  if (active?.token) return { token: active.token, account: active.account }
}

export class CodexLoginError extends Error {}
export type LoginProgress = 'checking' | 'installing' | 'authorizing' | 'verifying'

const started = z.object({ type: z.literal('chatgpt'), loginId: z.string().min(1), authUrl: z.string() })

function authorizationPage(value: string) {
  const page = URL.parse(value)
  const callback = page?.searchParams.get('redirect_uri')
  if (
    !page ||
    page.username ||
    page.password ||
    !['https://auth.openai.com', 'https://chatgpt.com'].includes(page.origin) ||
    !callback ||
    !/^http:\/\/(localhost|127\.0\.0\.1):\d{1,5}\/auth\/callback$/.test(callback)
  )
    throw new CodexLoginError('Codex returned an unexpected sign-in page. Update Codex on the Mac and retry.')
  return page.href
}

const platform = {
  find: localBinary,
  install: (signal: AbortSignal) => codexBinary(signal, undefined, { platform: 'darwin' }),
  open: async (url: string, signal: AbortSignal) =>
    (await runExecutable('/usr/bin/open', [url], { timeout: 10_000, signal })).success,
}

/** The browser and localhost callback are both on the Mac. No login URL or CLI frame enters Sky's web client. */
export async function connectCodex(
  signal: AbortSignal,
  progress: (step: LoginProgress) => void,
  reauthorize = false,
  mac = platform,
) {
  if (mac === platform && process.platform !== 'darwin')
    throw new CodexLoginError('Connect Codex in the owner’s Sky on a Mac.')
  progress('checking')
  let binary = await mac.find()
  if (binary) {
    try {
      if ((await login('check', signal, binary)) && !reauthorize) return
    } catch {
      // A system CLI may predate the account protocol. Leave it in place.
      binary = undefined
    }
  }
  signal.throwIfAborted()
  if (!binary) {
    progress('installing')
    try {
      binary = await mac.install(signal)
    } catch (error) {
      throw new CodexLoginError(
        error instanceof CodexInstallError
          ? error.message
          : 'Could not install Codex on the Mac. Check disk space and retry.',
      )
    }
    if ((await login('check', signal, binary)) && !reauthorize) return
  }
  await withCodexServer(binary, homedir(), isolatedWorkerEnv(), flags, signal, async (rpc) => {
    const { loginId, authUrl } = started.parse(await rpc.call('account/login/start', { type: 'chatgpt' }))
    const page = authorizationPage(authUrl)
    signal.throwIfAborted()
    if (!(await mac.open(page, signal)))
      throw new CodexLoginError('Could not open ChatGPT. Check the Mac’s default browser and retry.')
    progress('authorizing')
    for (;;) {
      const frame = await rpc.next()
      if (frame.method !== 'account/login/completed' || frame.params?.loginId !== loginId) continue
      if (frame.params.success !== true)
        throw new CodexLoginError('ChatGPT sign-in did not finish. Retry and approve access in the browser on the Mac.')
      break
    }
  })
  // Relay requests start new CLI processes. Verify the saved sign-in in exactly that context.
  progress('verifying')
  if (!(await login('check', signal, binary)))
    throw new CodexLoginError('Codex could not confirm the ChatGPT workspace. Check the account on the Mac and retry.')
}
