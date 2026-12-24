import { assert, test } from '#test'
import { type NeedsYouHost, NeedsYouError } from './host.ts'
import { createNeedsYouRoutes } from './mod.ts'
import type { Piece } from './types.ts'

const post = (body: unknown, headers: Record<string, string> = {}) => ({
  method: 'POST',
  headers: { 'content-type': 'application/json', ...headers },
  body: JSON.stringify(body),
})

test('createNeedsYouRoutes()', async () => {
  const done: string[] = []
  let owned = true
  const answer = (what: string) => async () => {
    done.push(what)
    return {} as never
  }
  const host = {
    report: answer('report'),
    check: answer('check'),
    setAside: async (id: string, [{ version }]: [Piece], how: string) => {
      if (version === 'old') throw new NeedsYouError('This changed while you were looking at it.')
      return answer(`${how} ${id}`)()
    },
    bringBack: (id: string) => answer(`back ${id}`)(),
  } as unknown as NeedsYouHost
  const app = createNeedsYouRoutes(host, { available: () => owned })
  const status = async (path: string, init?: RequestInit) => (await app.request(path, init)).status
  const aside = { id: 'message:one', seen: [{ id: 'one', version: 'v1' }], how: 'later' }

  assert({
    given: 'the page and its actions',
    should: 'answer each',
    actual: [
      await status('/report'),
      await status('/check', post({})),
      await status('/aside', post(aside)),
      await status('/back', post({ id: 'message:one' })),
      done,
    ],
    expected: [200, 200, 200, 200, ['report', 'check', 'later message:one', 'back message:one']],
  })
  assert({
    given: 'another site, a form, an unknown reason, broken JSON and an outdated page',
    should: 'refuse each and change nothing',
    actual: [
      await status('/check', post({}, { 'sec-fetch-site': 'cross-site' })),
      await status('/check', post({}, { origin: 'https://example.com' })),
      await status('/check', { method: 'POST', body: 'a=b', headers: { 'content-type': 'text/plain' } }),
      await status('/aside', post({ ...aside, how: 'delete' })),
      await status('/back', { ...post({}), body: '{' }),
      await status('/aside', post({ ...aside, seen: [{ id: 'one', version: 'old' }] })),
      done.length,
    ],
    expected: [403, 403, 415, 400, 400, 409, 4],
  })
  owned = false
  assert({
    given: 'a notebook that belongs to an agent',
    should: 'have no such page',
    actual: await status('/report'),
    expected: 404,
  })
})
