import { assert, test } from '#test'
import { publicPageTool, publicRequests } from './publicPage.ts'

test('Guest research admits only public HTTPS reads and checks each destination independently', async () => {
  const resolved: string[] = []
  const allow = publicRequests(async (host) => {
    resolved.push(host)
    if (host === 'unreachable.example.org') throw new Error('No answer')
    const address = { address: '93.184.216.34' }
    return host === 'mixed.example.org' ? [address, { address: '192.168.0.1' }] : [address]
  })
  const check = (url: string, method = 'GET') => allow(new URL(url), method)
  const site = 'https://catalog.example.org/'
  assert({
    given:
      'a page, a second script from the same site, unsafe destinations, changes, mixed addresses and a failed lookup',
    should: 'reuse a checked host for one page and refuse hidden local access and non-read operations',
    actual: [
      await check(site),
      await check(site + 'script', 'HEAD'),
      await check(site + 'order', 'POST'),
      await check('file:///private'),
      await check('http://catalog.example.org/'),
      await check('https://localhost/'),
      await check('https://127.0.0.1/'),
      await check('https://name:password@catalog.example.org/'),
      await check('https://catalog.example.org:8999/'),
      await check('https://mixed.example.org/'),
      await check('https://unreachable.example.org/'),
      resolved,
    ],
    expected: [
      true,
      true,
      false,
      false,
      false,
      false,
      false,
      false,
      false,
      false,
      false,
      ['catalog.example.org', 'mixed.example.org', 'unreachable.example.org'],
    ],
  })
})

test('The read tool accepts only a page and optional visible text and honors cancellation', async () => {
  const controller = new AbortController()
  const tool = publicPageTool(controller.signal)
  const run = (input: unknown) =>
    tool.execute('visit', input, undefined, undefined, {} as never).then(
      () => false,
      () => true,
    )
  const url = 'https://catalog.example.org/'
  const fields = await Promise.all(
    ['profile', 'headers', 'method', 'script', 'password'].map((field) => run({ url, [field]: 'forbidden' })),
  )
  controller.abort()
  assert({
    given: 'extra arguments or a canceled assignment',
    should: 'reject them before starting Chromium',
    actual: [...fields, await run({ url })],
    expected: [true, true, true, true, true, true],
  })
})
