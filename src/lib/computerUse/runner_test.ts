import { Buffer } from 'node:buffer'
import { mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import * as path from 'node:path'
import { agreementPdf } from '#lib/legalReview/testHelpers.ts'
import { assert, test } from '#test'
import { digest } from './files.ts'
import { runOperation, NotSubmitted, type Operation } from './journal.ts'
import { LocalBlock, type Selection } from './mac/protocol.ts'
import { runComputerTask, type ComputerHost } from './runner.ts'

const exportTask = {
  objective: 'Export report',
  action: 'export',
  documentId: 'Atlas',
  revision: '7',
  output: 'Atlas.pdf',
}
async function fixture(run: (fx: Awaited<ReturnType<typeof studio>>) => Promise<void>) {
  const fx = await studio()
  try {
    await run(fx)
  } finally {
    await rm(fx.dir, { recursive: true, force: true })
  }
}
async function studio() {
  const dir = await realpath(await mkdtemp(path.join(tmpdir(), 'sky-studio-')))
  const state = {
    title: 'Atlas revision 7',
    pdf: 'Atlas revision 7',
    heading: 'revision' as Selection['heading'],
    actions: [] as string[],
    calls: [] as string[],
    closed: 0,
    failure: '',
    enabled: true,
  }
  const host: ComputerHost = {
    directory: dir,
    desktop: dir,
    callId: 'chat-A',
    permissions: () => ({ inspect: true, background: state.enabled, visual: true, foreground: true, procedures: true }),
    driver: {
      select: async (input) => {
        state.calls.push(input.action)
        if (state.failure === 'denied') throw new LocalBlock('Access denied.')
        if (state.failure === 'revoked') state.enabled = false
        return {
          selected: {
            app: 'TextEdit',
            window: 'Report',
            answer: 'Revision 7',
            revision: '7',
            digest: digest(state.title),
            textDigest: digest(state.title),
            heading: state.heading,
          },
          authorizePublication: async () => {
            if (state.failure === 'stop') throw new LocalBlock('Stopped.')
            if (state.failure === 'race') await writeFile(path.join(dir, exportTask.output), 'Existing')
          },
          perform: async (attempt) => {
            state.actions.push(attempt)
            if (state.failure === 'disconnect') throw new Error('lost')
            return { answer: 'Verified', pdf: Buffer.from(agreementPdf(state.pdf)).toString('base64') }
          },
          close: () => {
            state.closed++
          },
        }
      },
    },
  }
  return { host, dir, state }
}
test('selected window, parameter validation and local revocation', async () =>
  fixture(async ({ host, state }) => {
    const results: string[] = []
    for (const req of [
      { objective: 'What revision?' },
      { ...exportTask, output: '../escape.pdf' },
      { ...exportTask, approved: true },
      { ...exportTask, action: 'arbitrary' },
      { ...exportTask, output: '.hidden.pdf' },
    ])
      results.push((await runComputerTask(req, host)).outcome)
    state.failure = 'revoked'
    results.push((await runComputerTask(exportTask, host)).outcome)
    assert({
      given: 'inspection, invalid capabilities and a revocation during approval',
      should: 'never send an action',
      actual: [results, state.calls, state.actions, state.closed],
      expected: [['completed', 'blocked', 'blocked', 'blocked', 'blocked', 'blocked'], ['inspect', 'export'], [], 2],
    })
  }))
test('background export is exclusive and reconciled after restart', async () =>
  fixture(async ({ host, dir, state }) => {
    const tasks = await Promise.all([host, { ...host, callId: 'chat-B' }].map((h) => runComputerTask(exportTask, h)))
    const file = path.join(dir, exportTask.output)
    const recovered = await runComputerTask(exportTask, { ...host, callId: 'C' })
    assert({
      given: 'the same revision and destination requested by two chats and a later CLI process',
      should: 'read back one PDF with one shared operation',
      actual: [
        tasks.map((t) => t.outcome),
        recovered.files,
        state.actions.length,
        recovered.verified[0]?.artifact?.digest,
      ],
      expected: [['completed', 'completed'], [file], 1, digest(await readFile(file))],
    })
    await writeFile(file, 'Replacement')
    const changed = await runComputerTask(exportTask, host)
    assert({
      given: 'replacement by the person',
      should: 'never overwrite the replacement or reuse an old receipt',
      actual: [changed.success, state.actions.length, await readFile(file, 'utf8')],
      expected: [false, 1, 'Replacement'],
    })
  }))
test('verification failures preserve existing files', async () =>
  fixture(async ({ host, dir, state }) => {
    state.pdf = 'Atlas revision 70'
    const mismatch = await runComputerTask(exportTask, host)
    const missing = !(await readdir(dir)).includes(exportTask.output)
    const file = path.join(dir, exportTask.output)
    await writeFile(file, 'Original')
    const occupied = await runComputerTask(exportTask, host)
    assert({
      given: 'wrong PDF contents, followed by a file conflict',
      should: 'reject both without publishing',
      actual: [mismatch.outcome, missing, occupied.outcome, state.actions.length, await readFile(file, 'utf8')],
      expected: ['blocked', true, 'blocked', 1, 'Original'],
    })
  }))
test('unknown input holds the destination without dispatching again', async () =>
  fixture(async ({ host, state }) => {
    state.failure = 'disconnect'
    const a = await runComputerTask(exportTask, host)
    const b = await runComputerTask(exportTask, { ...host, callId: 'B' })
    assert({
      given: 'the native app disappears after dispatch',
      should: 'preserve the uncertain operation across chats',
      actual: [a.outcome, b.outcome, a.unresolved, b.unresolved?.[0]?.attempt, state.actions.length],
      expected: ['partial', 'partial', b.unresolved, 1, 1],
    })
  }))
test('durable check precedes publication, not claimed success', async () =>
  fixture(async ({ dir }) => {
    let dispatches = 0
    let receipt: string | undefined
    const op: Operation = {
      directory: dir,
      callId: 'A',
      resource: 'report',
      binding: '7',
      prepare: async () => undefined,
      dispatch: async (_, checkpoint) => {
        dispatches++
        if (dispatches === 1) throw new NotSubmitted('No effect.')
        await checkpoint('checked')
        receipt = 'checked'
        throw new Error('reply lost')
      },
      verify: async (value) => (value && value === receipt ? { check: 'export', source: 'test' } : undefined),
      complete: 'Verified',
      recovery: 'Check',
    }
    const a = await runOperation(op)
    const b = await runOperation(op)
    const c = await runOperation({ ...op, callId: 'B' })
    const d = await runOperation({ ...op, binding: '8' })
    await writeFile(path.join(dir, 'operations', digest('report') + '.json'), 'null')
    const corrupt = await runOperation(op)
    assert({
      given: 'explicit rejection, lost reply, restart, conflict and a corrupt journal',
      should:
        'allow a second attempt only on positive rejection, reconcile the lost reply and fail closed on corruption',
      actual: [a.outcome, b.outcome, c.outcome, c.verified[0]?.attempt, d.outcome, corrupt.outcome, dispatches],
      expected: ['blocked', 'partial', 'completed', 2, 'blocked', 'blocked', 2],
    })
  }))
test('procedures require review, a bound preview, current controls and live approval', async () =>
  fixture(async ({ dir, host, state }) => {
    const run = (extra: object) => runComputerTask({ ...exportTask, ...extra }, host)
    const first = await run({ saveAs: 'Weekly' })
    const repeat = { procedure: 'Weekly', version: 1, output: 'Next.pdf' }
    const preview = () => run({ ...repeat, action: 'preview' })
    const unreviewed = await run(repeat)
    const inspect = await preview()
    const changed = await run({ ...repeat, output: 'Different.pdf' })
    const ok = await run(repeat)
    state.heading = 'version'
    const moved = await run({ ...repeat, action: 'preview', output: 'Third.pdf' })
    const repaired = await run({ output: 'Repaired.pdf', saveAs: 'Weekly' })
    const records = path.join(dir, 'procedures', 'Weekly')
    const definitions = await Promise.all(['1.json', '2.json'].map((f) => readFile(path.join(records, f), 'utf8')))
    assert({
      given: 'a changed destination, changed label and reviewed repair',
      should: 'preserve both parameter-free versions and authorize each new export independently',
      actual: [
        first.success,
        unreviewed.success,
        inspect.success,
        changed.success,
        ok.success,
        moved.success,
        repaired.success,
        state.actions.length,
        state.calls.filter((c) => c === 'review').length,
        definitions.every((v) => !v.includes('Atlas') && !v.includes(dir)),
      ],
      expected: [true, false, true, false, true, false, true, 3, 2, true],
    })
  }))
test('browser artifact identity is checked at native handoff', async () =>
  fixture(async ({ host, state, dir }) => {
    const file = path.join(dir, 'source.txt')
    await writeFile(file, state.title)
    const input = { ...exportTask, downloadCall: 'download' }
    const granted = {
      ...host,
      download: () => ({
        path: file,
        digest: digest(state.title),
        bytes: state.title.length,
        kind: 'text' as const,
        document: { id: 'Atlas', revision: '7', origin: 'https://example.com' },
      }),
    }
    const absent = await runComputerTask(input, host)
    const verified = await runComputerTask(input, granted)
    await writeFile(file, 'Atlas revision 8')
    const stale = await runComputerTask({ ...input, output: 'Second.pdf' }, granted)
    assert({
      given: 'an unbound, a valid and a changed input',
      should: 'only open the selected original',
      actual: [absent.success, verified.success, stale.success, state.calls],
      expected: [false, true, false, ['export']],
    })
  }))
test('last moment stop and a racing writer both prevent publication', async () =>
  fixture(async ({ host, dir, state }) => {
    state.failure = 'stop'
    const stopped = await runComputerTask(exportTask, host)
    const absent = !(await readdir(dir)).includes(exportTask.output)
    state.failure = 'race'
    const raced = await runComputerTask(exportTask, host)
    const again = await runComputerTask(exportTask, { ...host, callId: 'C' })
    assert({
      given: 'local stop before commit and another writer creating the destination between checks',
      should:
        'withdraw the first attempt, never overwrite the file or submit a third attempt, and remove staging files',
      actual: [
        stopped.outcome,
        absent,
        raced.outcome,
        again.outcome,
        state.actions.length,
        await readFile(path.join(dir, exportTask.output), 'utf8'),
        (await readdir(dir)).filter((f) => f.startsWith('.sky-')),
      ],
      expected: ['blocked', true, 'partial', 'partial', 2, 'Existing', []],
    })
  }))
test('visual targeting, foreground grants and takeover have separate boundaries', async () =>
  fixture(async ({ host, state, dir }) => {
    const click = { objective: 'Select the visible word', action: 'select', field: 'Example' }
    const read = { ...click, action: 'locate' }
    const passive = { ...host, permissions: () => ({ inspect: true, visual: true }) }
    const results: string[] = []
    for (const req of [click, read, { ...read, x: 1, y: 2 }, { ...read, field: 'Multiple words' }]) {
      results.push((await runComputerTask(req, passive)).outcome)
    }
    const controller = new AbortController()
    const driver = host.driver!
    const stop = {
      ...host,
      signal: controller.signal,
      driver: {
        select: async (...args: Parameters<typeof driver.select>) => {
          const session = await driver.select(...args)
          controller.abort()
          return session
        },
      },
    }
    results.push((await runComputerTask(click, stop)).outcome)
    results.push((await runComputerTask(click, host)).outcome)
    const file = path.join(dir, 'operations', digest('selection:' + digest(state.title)) + '.json')
    const journal = await readFile(file, 'utf8')
    assert({
      given: 'a visual grant, coordinates, a cancelled local grant and an explicitly enabled foreground command',
      should: 'allow only one physical action and keep the chosen word out of durable receipts',
      actual: [results, state.actions.length, journal.includes('Example'), journal.includes('verified-selection')],
      expected: [['blocked', 'completed', 'blocked', 'blocked', 'partial', 'completed'], 1, false, true],
    })
  }))
