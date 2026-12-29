import { spyOn } from 'bun:test'
import type { AgentsHost } from '#lib/agents/host.ts'
import * as login from '#lib/agents/inference/codexLogin.ts'
import { assert, test } from '#test'
import { createAgentRoutes } from './mod.ts'

test('Codex sign-in belongs to the owner and the browser can neither inject CLI options nor read login details', async () => {
  let guest = false
  const host = {
    identity: () => (guest ? { key: '_self' } : undefined),
    requireOwner() {},
  } as unknown as AgentsHost
  const app = createAgentRoutes(host, '/sample/sessions', { trashDir: '/sample/trash', removeAgent: async () => {} })
  const send = (body: object, origin = 'http://localhost') =>
    app.request('http://localhost/codex/connect', {
      method: 'POST',
      headers: { origin, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    })
  const started = Promise.withResolvers<void>()
  const finish = Promise.withResolvers<void>()
  const attempt = spyOn(login, 'connectCodex').mockImplementation(async (_signal, progress) => {
    progress('checking')
    started.resolve()
    await finish.promise
    throw new Error('private diagnostic')
  })
  try {
    guest = true
    const blocked = await send({})
    const status = await app.request('http://localhost/codex/login-status', { method: 'POST' })
    guest = false
    const foreign = await send({}, 'https://example.org')
    const override = await send({ authUrl: 'https://example.org' })
    const first = await send({})
    await started.promise
    const busy = await send({})
    finish.resolve()
    const body = await first.text()
    assert({
      given: 'a VM, a foreign origin, an override, and a second tab racing an existing sign-in',
      should: 'start only one owner flow, report its failure and keep the diagnostic private',
      actual: [
        blocked.status,
        status.status,
        foreign.status,
        override.status,
        busy.status,
        attempt.mock.calls.length,
        first.headers.get('cache-control')?.includes('no-store'),
        body.includes('private diagnostic'),
        body
          .trim()
          .split('\n')
          .map((line) => JSON.parse(line).step),
      ],
      expected: [403, 403, 403, 400, 409, 1, true, false, ['checking', 'failed']],
    })
  } finally {
    finish.resolve()
    attempt.mockRestore()
  }
})
