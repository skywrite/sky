import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import process from 'node:process'
import { Readable } from 'node:stream'
import { assert, test } from '#test'
import { CodexServerClosed, codexLines, withCodexServer } from './codexServer.ts'

async function read(...chunks: Buffer[]) {
  return Array.fromAsync(codexLines(Readable.from(chunks)))
}

for (const separator of ['\u2028', '\u2029']) {
  const name = 'U+' + separator.charCodeAt(0).toString(16)
  test('Codex keeps literal ' + name + ' inside a JSON string', async () => {
    const text = 'left' + separator + 'right'
    const line = JSON.stringify({ method: 'delta', params: { text } })
    const lines = await read(Buffer.from(line + '\n'))
    assert({
      given: 'one UTF-8 frame containing ' + name,
      should: 'parse as one complete message',
      actual: lines.length === 1 && lines[0] === line && JSON.parse(lines[0]).params.text === text,
      expected: true,
    })
  })
}

test('Codex decodes split UTF-8 sequences and split CRLF', async () => {
  const line = JSON.stringify({ result: '\u00e9\u2028\u{1f30d}\u2029' })
  const bytes = Buffer.from(line + '\r\n')
  const lines = await read(...Array.from(bytes, (byte) => Buffer.of(byte)))
  assert({
    given: 'one byte per stdout chunk',
    should: 'preserve every character and remove the CRLF',
    actual: lines.length === 1 && lines[0] === line,
    expected: true,
  })
})

test('Codex ignores blank lines and treats only LF as a delimiter', async () => {
  assert({
    given: 'empty lines, multiple frames, a bare CR within JSON and a final frame at EOF',
    should: 'return each nonempty frame in order',
    actual: await read(Buffer.from('\n\r\n{"id":1}\r\n\n{\r"id":2}\n{"id":3}')),
    expected: ['{"id":1}', '{\r"id":2}', '{"id":3}'],
  })
})

async function syntheticCodex() {
  const root = await mkdtemp(join(tmpdir(), 'sky-codex-server-'))
  const cli = join(root, 'codex')
  const interruptFile = join(root, 'interrupt.json')
  await writeFile(
    cli,
    `#!${process.execPath}
import { writeFileSync } from 'node:fs'
import { createInterface } from 'node:readline'
const out = (data) => process.stdout.write(JSON.stringify(data) + '\\n')
for await (const line of createInterface({ input: process.stdin })) {
  const { id, method, params } = JSON.parse(line)
  if (method === 'initialize') out({ id, result: {} })
  else if (method === 'separators') {
    out({ id, result: { line: 'left\\u2028right', paragraph: 'top\\u2029bottom' } })
    out({ method: 'next', params: { label: 'Atlas' } })
  } else if (method === 'malformed') {
    process.stdout.write('invalid Atlas text\\n')
  } else if (method === 'eof') {
    process.exit(0)
  } else if (method === 'turn/start') {
    out({ id, result: { turn: { id: 'turn-1' } } })
  } else if (method === 'turn/interrupt') {
    writeFileSync(process.argv[1].replace(/codex$/, 'interrupt.json'), JSON.stringify({ id, method, params }))
    process.exit(0)
  }
}
`,
    { mode: 0o700 },
  )
  return {
    root,
    cli,
    interrupt: async () => JSON.parse(await readFile(interruptFile, 'utf8')),
    close: () => rm(root, { recursive: true, force: true }),
  }
}

test('withCodexServer keeps literal U+2028 and U+2029 in responses and reads the next frame', async () => {
  const server = await syntheticCodex()
  try {
    const result = await withCodexServer(server.cli, server.root, {}, [], AbortSignal.timeout(5000), async (rpc) => {
      const reply = await rpc.call('separators', {})
      const follow = await rpc.next()
      return { reply, follow }
    })
    assert({
      given: 'a child response containing literal U+2028 and U+2029 followed by another frame',
      should: 'decode the response intact and continue reading the following message',
      actual: result,
      expected: {
        reply: { line: 'left\u2028right', paragraph: 'top\u2029bottom' },
        follow: { method: 'next', params: { label: 'Atlas' } },
      },
    })
  } finally {
    await server.close()
  }
})

test('withCodexServer sanitizes malformed frames, reports premature EOF and interrupts active turns on abort', async () => {
  const server = await syntheticCodex()
  try {
    const malformed = await withCodexServer(server.cli, server.root, {}, [], AbortSignal.timeout(5000), async (rpc) => {
      await rpc.call('malformed', {})
    }).catch((error: unknown) => (error instanceof Error ? error.message : ''))
    const closed = await withCodexServer(server.cli, server.root, {}, [], AbortSignal.timeout(5000), async (rpc) => {
      await rpc.call('eof', {})
    }).catch((error: unknown) => error instanceof CodexServerClosed)
    const controller = new AbortController()
    const reason = new Error('Atlas canceled')
    const aborted = await withCodexServer(server.cli, server.root, {}, [], controller.signal, async (rpc) => {
      await rpc.call('turn/start', { threadId: 'thread-1' })
      const pending = rpc.next()
      setTimeout(() => controller.abort(reason), 20)
      await pending
    }).catch((error: unknown) => error)
    assert({
      given: 'malformed output, premature EOF and an abort during a pending read of an active turn',
      should:
        'return the fixed protocol error, throw CodexServerClosed, preserve the abort reason and send turn/interrupt',
      actual: [malformed, closed, aborted === reason, await server.interrupt()],
      expected: [
        'Unexpected Codex protocol message. Check the CLI version.',
        true,
        true,
        { id: 'interrupt', method: 'turn/interrupt', params: { threadId: 'thread-1', turnId: 'turn-1' } },
      ],
    })
  } finally {
    await server.close()
  }
})
