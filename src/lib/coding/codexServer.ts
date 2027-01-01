import { spawn } from 'node:child_process'
import process from 'node:process'
import { StringDecoder } from 'node:string_decoder'
import { z } from 'zod'

const frame = z.object({
  id: z.union([z.string(), z.number()]).optional(),
  method: z.string().optional(),
  params: z.record(z.string(), z.unknown()).optional(),
  error: z.unknown().optional(),
  result: z.unknown().optional(),
})

const missingRollout = z.object({
  code: z.literal(-32600),
  message: z.string().startsWith('no rollout found for thread id '),
})
export class MissingCodexThread extends Error {}
export class CodexServerClosed extends Error {}

export interface CodexRpc {
  call: (method: string, params: object) => Promise<unknown>
  send: (message: object) => void
  next: () => Promise<z.infer<typeof frame>>
}

// JSONL uses LF only. Bun's readline also splits on Unicode separators inside JSON strings.
export async function* codexLines(input: AsyncIterable<Uint8Array>) {
  const decoder = new StringDecoder('utf8')
  let pending = ''
  for await (const chunk of input) {
    const lines = decoder.write(chunk).split('\n')
    lines[0] = pending + lines[0]
    pending = lines.pop()!
    for (const part of lines) {
      const line = part.endsWith('\r') ? part.slice(0, -1) : part
      if (line) yield line
    }
  }
  pending += decoder.end()
  if (pending) yield pending
}

/** A private stdio session. The host only asks for auth. Only the guest starts threads.
 * Never put protocol messages (including auth responses) or CLI diagnostics in an error. */
export async function withCodexServer<T>(
  binary: string,
  cwd: string,
  env: NodeJS.ProcessEnv,
  flags: string[],
  signal: AbortSignal,
  run: (rpc: CodexRpc) => Promise<T>,
): Promise<T> {
  signal.throwIfAborted()
  const child = spawn(binary, ['app-server', ...flags], { cwd, env, detached: true, stdio: ['pipe', 'pipe', 'ignore'] })
  const input = codexLines(child.stdout)
  let active: { threadId: string; turnId: string } | undefined
  let stopped = false
  const terminate = (reason: NodeJS.Signals = 'SIGTERM') => {
    if (child.pid && child.exitCode === null && child.signalCode === null) {
      try {
        process.kill(-child.pid, reason)
      } catch {
        child.kill(reason)
      }
    }
  }
  const stop = () => {
    if (stopped) return
    stopped = true
    child.stdout.destroy()
    if (signal.aborted && active && child.stdin.writable) {
      // Give Codex a chance to cancel its own PTYs before terminating the process group.
      child.stdin.end(JSON.stringify({ method: 'turn/interrupt', id: 'interrupt', params: active }) + '\n')
      setTimeout(terminate, 500).unref()
    } else {
      child.stdin.end()
      terminate()
    }
  }
  child.on('error', stop)
  child.stdin.on('error', stop)
  child.stdout.on('error', stop)
  signal.addEventListener('abort', stop, { once: true })
  const send = (message: object) => {
    signal.throwIfAborted()
    child.stdin.write(JSON.stringify(message) + '\n')
  }
  const next = async () => {
    const entry = await input.next().catch(() => ({ done: true as const }))
    signal.throwIfAborted()
    if (entry.done) throw new CodexServerClosed('Codex disconnected. Check the CLI installation and retry.')
    try {
      return frame.parse(JSON.parse(entry.value))
    } catch {
      throw new Error('Unexpected Codex protocol message. Check the CLI version.')
    }
  }
  let id = 0
  async function call(method: string, params: object) {
    send({ method, id: ++id, params })
    for (;;) {
      const message = await next()
      if (message.method && message.id !== undefined) {
        send({ id: message.id, error: { code: -32601, message: 'Unavailable' } })
      } else if (message.id === id) {
        if (method === 'thread/resume' && missingRollout.safeParse(message.error).success)
          throw new MissingCodexThread('The saved Codex thread is unavailable.')
        if (message.error) throw new Error('Codex could not complete ' + method + '. Check the CLI version and retry.')
        if (method === 'turn/start' && 'threadId' in params && typeof params.threadId === 'string') {
          const result = z.object({ turn: z.object({ id: z.string() }) }).parse(message.result)
          active = { threadId: params.threadId, turnId: result.turn.id }
        }
        return message.result
      }
    }
  }
  try {
    await call('initialize', {
      clientInfo: { name: 'sky', title: 'Sky', version: '1' },
      capabilities: { experimentalApi: true },
    })
    send({ method: 'initialized' })
    return await run({ call, send, next })
  } finally {
    signal.removeEventListener('abort', stop)
    stop()
    // The guest may immediately continue the same work with another harness.
    // Wait for the interrupted CLI to release its tools before handing over.
    if (active && child.pid && child.exitCode === null && child.signalCode === null) {
      const force = setTimeout(() => terminate('SIGKILL'), 1500)
      await new Promise<void>((resolve) => child.once('exit', () => resolve()))
      clearTimeout(force)
    }
  }
}
