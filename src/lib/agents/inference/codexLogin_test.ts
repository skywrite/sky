import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import process from 'node:process'
import { assert, test } from '#test'
import { connectCodex } from './codexLogin.ts'

// The synthetic CLI persists its state next to itself. The browser never opens.
async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'sky-connection-'))
  const cli = join(root, 'codex')
  const state = join(root, 'state')
  const methods = join(root, 'methods')
  await writeFile(
    cli,
    `#!${process.execPath}
import { createInterface } from 'node:readline'
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs'
const file = (name) => process.argv[1].replace(/codex$/, name)
const mode = readFileSync(file('state'), 'utf8')
const write = (data) => process.stdout.write(JSON.stringify(data) + '\\n')
for await (const line of createInterface({ input: process.stdin })) {
  const { id, method, params } = JSON.parse(line)
  if (!id) continue
  appendFileSync(file('methods'), method + (params.includeToken ? ' with token' : '') + '\\n')
  if (method === 'initialize') write({ id, result: {} })
  else if (method === 'getAuthStatus') write({ id, result: { authMethod: mode === 'signed' ? 'chatgpt' : 'apikey' } })
  else if (method === 'accountSession/list') write({ id, result: { sessions: mode === 'signed' ? [{ isActive: true, selectedWorkspaceAccountId: 'sample' }] : [] } })
  else if (method === 'account/login/start' && params.type === 'chatgpt') {
    const host = mode === 'foreign' ? 'example.org' : 'auth.openai.com'
    const authUrl = 'https://' + host + '/oauth/authorize?redirect_uri=http%3A%2F%2Flocalhost%3A1455%2Fauth%2Fcallback'
    write({ id, result: { loginId: 'current', type: 'chatgpt', authUrl } })
    write({ method: 'account/login/completed', params: { loginId: 'unrelated', success: false } })
    if (mode === 'waiting') continue
    if (mode === 'ok') writeFileSync(file('state'), 'signed')
    write({ method: 'account/login/completed', params: { loginId: 'current', success: mode !== 'denied', error: 'private details' } })
  } else process.exit(1)
}
`,
    { mode: 0o700 },
  )
  const events: string[] = []
  let available = false
  const mac = {
    find: async () => (available ? cli : undefined),
    install: async () => {
      available = true
      return cli
    },
    open: async (url: string) => {
      events.push('open ' + new URL(url).hostname)
      return true
    },
  }
  return {
    events,
    methods: () => readFile(methods, 'utf8'),
    async run(mode: string, signal = AbortSignal.timeout(5000), reauthorize = false) {
      events.length = 0
      await writeFile(state, mode)
      await connectCodex(signal, (step) => events.push(step), reauthorize, mac)
      return [...events]
    },
    close: () => rm(root, { recursive: true, force: true }),
  }
}

test('Connecting Codex installs once, matches the browser callback and reuses the Mac session', async () => {
  const f = await fixture()
  try {
    const first = await f.run('ok')
    const second = await f.run('signed')
    const expired = await f.run('signed', AbortSignal.timeout(5000), true)
    const methods = await f.methods()
    assert({
      given: 'a missing CLI, an existing ChatGPT session and a revoked session that still appears cached',
      should: 'sign in only when necessary, verify persistence and never ask for tokens during setup',
      actual: [first, second, expired, methods.includes('with token'), methods.split('account/login/start').length - 1],
      expected: [
        ['checking', 'installing', 'open auth.openai.com', 'authorizing', 'verifying'],
        ['checking'],
        ['checking', 'open auth.openai.com', 'authorizing', 'verifying'],
        false,
        2,
      ],
    })
  } finally {
    await f.close()
  }
})

test('A browser refusal, an untrusted URL, an unsaved session or cancellation cannot complete setup', async () => {
  const f = await fixture()
  try {
    const failure = (mode: string) =>
      f.run(mode).then(
        () => '',
        (err) => String(err.message),
      )
    const foreign = await failure('foreign')
    const opened = f.events.some((item) => item.startsWith('open '))
    const denied = await failure('denied')
    const unsaved = await failure('unsaved')
    const controller = new AbortController()
    const canceled = f.run('waiting', controller.signal).catch((error) => error.name)
    for (let i = 0; i < 100 && !f.events.includes('authorizing'); i++)
      await new Promise((resolve) => setTimeout(resolve, 10))
    controller.abort()
    assert({
      given: 'failed and canceled sign-ins',
      should: 'open only the approved site, omit CLI details and release the pending sign-in',
      actual: [
        foreign.includes('unexpected'),
        opened,
        denied.includes('did not finish'),
        denied.includes('private details'),
        unsaved.includes('workspace'),
        f.events.includes('authorizing'),
        await canceled,
      ],
      expected: [true, false, true, false, true, true, 'AbortError'],
    })
  } finally {
    await f.close()
  }
})
