import { spyOn } from 'bun:test'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import process from 'node:process'
import { setTimeout as delay } from 'node:timers/promises'
import OpenAI from 'openai'
import { renderImages } from '#commands/all/ai/image/lib/render.ts'
import { createModelFetch } from '#shared/ai/llm/modelFetch.ts'
import * as transport from '#shared/ai/sharedInference.ts'
import { modelsConnected, sharedFetch, sharedModelReady } from '#shared/ai/sharedInference.ts'
import { assert, test } from '#test'
import { serveChannel } from './channel.ts'
import { forward } from './policy.ts'
import { failure, readFailure } from './rejection.ts'

test('The VM relay transports concurrent native streams, multipart image edits and cancellation', async () => {
  // A short socket name fits the Unix path limit even with a long system temp directory.
  const home = await mkdtemp('/tmp/sky-relay-')
  await mkdir(join(home, '.sky'))
  const script = await readFile(new URL('./guestRelay.ts', import.meta.url), 'utf8')
  const child = spawn(process.execPath, ['--no-env-file', '-e', script], { env: { HOME: home } })
  const guest = sharedFetch(join(home, '.sky/inference.sock'))
  const png = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
    'base64',
  )
  const results: unknown[] = []
  let cancelled = false
  let calls = 0
  const network = (async (url: string, init: RequestInit) => {
    calls++
    if (url.endsWith('/edits')) {
      const form = init.body as FormData
      const image = form.get('image[]') ?? form.get('image')
      results.push(image instanceof Blob && Buffer.from(await image.arrayBuffer()).equals(png))
      return Response.json({ created: 0, data: [{ b64_json: png.toString('base64') }] })
    }
    if (String(init.body).includes('interrupt')) {
      return new Promise<Response>((_, reject) =>
        init.signal?.addEventListener('abort', () => {
          cancelled = true
          reject(new Error('aborted'))
        }),
      )
    }
    return new Response('data: ' + 'z'.repeat(140000) + '\n\n', { headers: { 'content-type': 'text/event-stream' } })
  }) as unknown as typeof fetch
  const channel = serveChannel(
    child,
    async () => true,
    () => {},
    (call, signal, reserve) => {
      if (JSON.stringify(call).includes('guest-secret')) throw new Error('Guest credentials crossed the channel.')
      return forward(call, signal, reserve, network, async () => 'host-key')
    },
  )
  try {
    for (let i = 0; i < 100 && !channel.ready(); i++) await delay(20)
    assert({
      given: 'a host relay with inline tool support',
      should: 'answer a recovery check without calling a provider',
      actual: [await sharedModelReady(false, join(home, '.sky/inference.sock')), calls],
      expected: [true, 0],
    })
    const client = new OpenAI({ apiKey: 'guest-secret', fetch: guest, maxRetries: 0 })
    const message = (text: string, signal?: AbortSignal) =>
      guest('https://api.anthropic.com/v1/messages', {
        method: 'POST',
        signal,
        headers: { 'content-type': 'application/json', 'x-api-key': 'guest-secret' },
        body: JSON.stringify({ model: 'claude-sonnet-5-5', messages: [{ role: 'user', content: text }] }),
      })
    const [images, response] = await Promise.all([
      renderImages(
        {
          prompt: 'A blue tile',
          model: 'gpt-image-2.6-sunburst',
          quality: 'medium',
          count: 1,
          refs: [{ name: 'input.png', mediaType: 'image/png', data: png }],
        },
        client,
      ),
      message('hello'),
    ])
    assert({
      given: 'an OpenAI SDK upload and a long Anthropic stream over one socket',
      should: 'keep the two payloads separate',
      actual: [calls, results, Buffer.from(images[0].data).equals(png), (await response.text()).length],
      expected: [2, [true], true, 140008],
    })
    const controller = new AbortController()
    const pending = message('interrupt', controller.signal).catch(() => null)
    for (let i = 0; i < 80 && calls < 3; i++) await delay(10)
    controller.abort()
    await pending
    for (let i = 0; i < 80 && !cancelled; i++) await delay(10)
    assert({
      given: 'the guest cancels before the model responds',
      should: 'abort the host provider request',
      actual: cancelled,
      expected: true,
    })
    const batch = new AbortController()
    const waiting = Array.from({ length: 6 }, () => message('interrupt', batch.signal).catch(() => null))
    try {
      for (let i = 0; i < 100 && calls < 9; i++) await delay(10)
      const busy = await message('overflow', AbortSignal.timeout(2000))
      assert({
        given: 'six outstanding requests and a seventh call',
        should: 'return a retryable diagnostic without charging or closing the channel',
        actual: [busy.status, readFailure(busy.headers), calls, channel.ready()],
        expected: [429, failure('busy', 'request', 429), 9, true],
      })
    } finally {
      batch.abort()
      await Promise.all(waiting)
    }
  } finally {
    channel.stop()
    await rm(home, { recursive: true, force: true })
  }
})

test('Local models stay on the guest while a shared connection is available', async () => {
  const route = spyOn(transport, 'modelTransport').mockReturnValue(
    (async () => new Response('shared')) as unknown as typeof fetch,
  )
  try {
    const local = await createModelFetch({ local: true })('data:text/plain,guest')
    const cloud = await createModelFetch()('data:text/plain,guest')
    assert({
      given: 'the two provider transports in the same process',
      should: 'only send cloud calls to the relay',
      actual: [await local.text(), await cloud.text(), route.mock.calls.length],
      expected: ['guest', 'shared', 1],
    })
  } finally {
    route.mockRestore()
  }
})

test('The guest can tell a live relay from the socket a crash leaves behind', async () => {
  const home = await mkdtemp('/tmp/sky-relay-')
  const socket = join(home, '.sky/inference.sock')
  await mkdir(join(home, '.sky'))
  const script = await readFile(new URL('./guestRelay.ts', import.meta.url), 'utf8')
  const child = spawn(process.execPath, ['--no-env-file', '-e', script], { env: { HOME: home } })
  try {
    const missing = await modelsConnected(socket)
    await once(child.stdout, 'data')
    const live = await modelsConnected(socket)
    child.kill('SIGKILL')
    await once(child, 'exit')
    assert({
      given: 'a relay that has not started, is running, and was killed',
      should: 'only call it connected while something answers, even though the socket is still there',
      actual: [missing, live, existsSync(socket), await modelsConnected(socket)],
      expected: [false, true, true, false],
    })
  } finally {
    child.kill('SIGKILL')
    await rm(home, { recursive: true, force: true })
  }
})
