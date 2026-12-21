import { Buffer } from 'node:buffer'
import { execFile, spawn } from 'node:child_process'
import { lstat, readFile, realpath } from 'node:fs/promises'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { digest } from '../files.ts'
import type { OpenWindow } from '../operator/contract.ts'
import { LocalBlock, type NativeDriver, protocol, response } from './protocol.ts'

const bundle = fileURLToPath(new URL('../../../../native/macos/build/SkyComputer.app', import.meta.url))
const binary = bundle + '/Contents/MacOS/SkyComputer'
const environment = { PATH: '/usr/bin:/bin:/usr/sbin:/sbin' }
async function verifyInstallation(signal: AbortSignal) {
  if (process.platform !== 'darwin')
    throw new LocalBlock('Computer tasks require a local Mac. Browser tasks are still available.')
  try {
    const stat = await lstat(binary)
    if (!stat.isFile() || stat.mode & 0o022 || stat.uid !== process.getuid?.() || (await realpath(binary)) !== binary)
      throw new Error()
    const pin = (await readFile(bundle + '.sha256', 'utf8')).trim()
    if (!pin || digest(await readFile(binary)) !== pin) throw new Error()
    await promisify(execFile)(
      '/usr/bin/codesign',
      ['--verify', '--strict', '-R', '=identifier "org.skywrite.computer"', bundle],
      { env: environment, timeout: 5000, signal },
    )
  } catch {
    throw new LocalBlock(
      'The Mac helper is missing or its signature changed. Build it locally with native/macos/build.sh and try again.',
    )
  }
}

/** A private connection for one local grant. No model keys or notebook environment. */
async function connect(action: string, signal: AbortSignal) {
  await verifyInstallation(signal)
  signal.throwIfAborted()
  const id = crypto.randomUUID()
  const child = spawn(binary, [], { env: environment, cwd: '/', stdio: ['pipe', 'pipe', 'ignore'] })
  const disconnected = new AbortController()
  const close = () => {
    disconnected.abort()
    signal.removeEventListener('abort', close)
    child.stdin.destroy()
    child.stdout.destroy()
    child.kill('SIGKILL')
  }
  signal.addEventListener('abort', close, { once: true })
  let broken = false
  let outstanding: ((reason: unknown) => void) | undefined
  const fail = () => {
    disconnected.abort()
    broken = true
    outstanding?.(new Error('The Mac helper disconnected.'))
  }
  child.on('error', fail)
  // Wait for buffered replies to drain when the helper exits immediately after responding.
  child.on('close', fail)
  child.stdin.on('error', fail)
  child.stdout.on('error', fail)
  let step = 0
  async function exchange(payload: object) {
    signal.throwIfAborted()
    if (broken || outstanding) throw new Error('Mac helper is unavailable.')
    const seq = step++
    const wire = JSON.stringify({ version: protocol, id, step: seq, ...payload }) + '\n'
    if (Buffer.byteLength(wire) > 65536) throw new LocalBlock('This request is too long to review safely.')
    const raw = await new Promise<string>((resolve, reject) => {
      outstanding = reject
      let count = 0
      const parts: Buffer[] = []
      const collect = (data: Buffer) => {
        count += data.length
        if (count > 12_010_000) {
          reject(new Error('Oversized native response.'))
          return
        }
        const end = data.indexOf(10)
        if (end !== -1 && end !== data.length - 1) {
          reject(new Error('Unexpected native response.'))
          return
        }
        parts.push(data)
        if (end !== -1) resolve(Buffer.concat(parts).toString('utf8'))
      }
      child.stdout.on('data', collect)
      child.stdin.write(wire)
    }).finally(() => {
      outstanding = undefined
      child.stdout.removeAllListeners('data')
    })
    const reply = response.parse(JSON.parse(raw))
    if (reply.step !== seq || reply.id !== id) throw new Error('Stale response.')
    if (reply.result.kind === 'blocked') throw new LocalBlock(reply.result.message)
    if (reply.result.kind === 'uncertain') throw new Error('Uncertain input.')
    return reply.result
  }
  try {
    const hello = await exchange({ kind: 'hello' })
    if (hello.kind !== 'ready' || !hello.capabilities.includes(action))
      throw new LocalBlock('This Mac helper build does not support this operation. Complete that step manually.')
    return {
      exchange,
      close,
      disconnected: disconnected.signal,
      get step() {
        return step
      },
    }
  } catch (error) {
    close()
    throw error
  }
}

const open: OpenWindow = async (input, signal) => {
  const { exchange, close, disconnected } = await connect('task', signal)
  try {
    const selected = await exchange({ kind: 'select', input })
    if (selected.kind !== 'opened') throw new Error('Missing window grant.')
    return {
      disconnected,
      close,
      async observe() {
        const result = await exchange({ kind: 'observe' })
        if (result.kind !== 'observation') throw new Error('Expected a fresh observation.')
        return result.view
      },
      async prepare(token, command) {
        const result = await exchange({ kind: 'prepare', token, command })
        if (result.kind === 'stale') return 'stale'
        if (result.kind !== 'prepared') throw new Error('Expected local approval.')
        return 'ready'
      },
      async dispatch(attempt) {
        const result = await exchange({ kind: 'dispatch', attempt })
        if (result.kind !== 'submitted') throw new Error('Unknown action outcome.')
      },
    }
  } catch (error) {
    close()
    throw error
  }
}

export const macDriver: NativeDriver = {
  open,
  async select(input, signal) {
    const connection = await connect(input.action, signal)
    const { exchange, close } = connection
    try {
      const pick = await exchange({ kind: 'select', input })
      if (pick.kind !== 'selected') throw new Error('Missing selection.')
      return {
        selected: pick.selection,
        close,
        authorizePublication: async () => {
          if (input.action !== 'export' || connection.step !== 3) throw new Error('No pending export.')
          const result = await exchange({ kind: 'publish' })
          if (result.kind !== 'publish') throw new Error('Publication was not approved.')
        },
        perform: async (attempt) => {
          if (connection.step !== 2) throw new Error('This grant has already been used.')
          const finished = await exchange({ kind: 'perform', attempt })
          if (finished.kind !== 'verified') throw new Error('No result.')
          return finished.performed
        },
      }
    } catch (error) {
      close()
      throw error
    }
  },
}
