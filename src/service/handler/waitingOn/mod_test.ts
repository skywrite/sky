import { assert, test } from '#test'
import { WaitingError, type WaitingHost } from './host.ts'
import { createWaitingRoutes } from './mod.ts'

const post = (body: unknown, headers: Record<string, string> = {}) => ({
  method: 'POST',
  headers: { 'content-type': 'application/json', ...headers },
  body: JSON.stringify(body),
})

test('createWaitingRoutes()', async () => {
  const done: string[] = []
  let owned = true
  const answer = (what: string) => {
    done.push(what)
    return Promise.resolve({} as never)
  }
  const host = {
    report: ({ look = false } = {}) => answer(look ? 'look' : 'report'),
    check: () => answer('check'),
    settle: async (id: string, version: string, how: string) => {
      if (version === 'old') throw new WaitingError('This changed while you were looking at it.')
      return answer(`${how} ${id}`)
    },
    bringBack: (id: string) => answer(`back ${id}`),
    nudge: (id: string, version: string, { action }: { action: string }) => answer(`${action} ${id} ${version}`),
  } as unknown as WaitingHost
  const app = createWaitingRoutes(host, { available: () => owned })
  const status = async (path: string, init?: RequestInit) => (await app.request(path, init)).status
  const settle = { id: 'nda', version: 'v1', how: 'have' }

  assert({
    given: 'the page and its actions',
    should: 'answer each',
    actual: [
      await status('/report'),
      await status('/report?look=1'),
      await status('/check', post({})),
      await status('/settle', post(settle)),
      await status('/back', post({ id: 'nda' })),
      await status('/nudge', post({ id: 'nda', version: 'v1', command: { action: 'open' } })),
      done,
    ],
    expected: [200, 200, 200, 200, 200, 200, ['report', 'look', 'check', 'have nda', 'back nda', 'open nda v1']],
  })
  assert({
    given: 'another site, a form, an unknown way, broken JSON, an outdated page and an unknown step of a note',
    should: 'refuse each and change nothing',
    actual: [
      await status('/check', post({}, { 'sec-fetch-site': 'cross-site' })),
      await status('/nudge', post({}, { origin: 'https://example.com' })),
      await status('/check', { method: 'POST', body: 'a=b', headers: { 'content-type': 'text/plain' } }),
      await status('/settle', post({ ...settle, how: 'delete' })),
      await status('/back', { ...post({}), body: '{' }),
      await status('/settle', post({ ...settle, version: 'old' })),
      await status('/nudge', post({ id: 'nda', version: 'v1', command: { action: 'sendNow' } })),
      done.length,
    ],
    expected: [403, 403, 415, 400, 400, 409, 400, 6],
  })
  owned = false
  assert({
    given: 'a notebook that belongs to an agent',
    should: 'have no such page',
    actual: await status('/report'),
    expected: 404,
  })
})
