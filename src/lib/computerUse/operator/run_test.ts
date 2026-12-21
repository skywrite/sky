import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import * as path from 'node:path'
import { MockLanguageModelV3 } from 'ai/test'
import { assert, test } from '#test'
import { digest } from '../files.ts'
import { Procedures } from '../procedures.ts'
import { runComputerTask, type ComputerHost } from '../runner.ts'
import type { Control, DesktopCommand, Observation, PlannerInput } from './contract.ts'
import { desktopPlanner } from './planner.ts'

const request = {
  action: 'task',
  mode: 'background',
  objective: 'Find Atlas in the catalog and select the matching row.',
}
const goal = { label: 'Atlas', selected: true }
const first = { kind: 'act', ref: 1, verb: 'replace', text: 'Atlas', goals: [goal] }
const choose = { kind: 'act', ref: 2, verb: 'select' }
const finish = { kind: 'finish', refs: [2] }
async function fixture(work: (fx: ReturnType<typeof catalog>) => Promise<void>) {
  const directory = await mkdtemp(path.join(tmpdir(), 'sky-operator-'))
  try {
    await work(catalog(directory))
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
}
function catalog(directory: string) {
  const state = {
    label: 'Search',
    reviews: [] as string[],
    actions: [] as string[],
    closed: 0,
    visual: [] as boolean[],
    disconnected: new AbortController(),
    query: '',
    selected: false,
    prepared: 0,
    fault: '',
    windows: [] as string[],
    reads: 0,
  }
  const host: ComputerHost = {
    directory,
    callId: 'a',
    permissions: () => ({ operator: true, inspect: true, background: true }),
    driver: {
      select: async (input) => {
        if (input.action !== 'review' || state.fault === 'decline') throw new Error('Unexpected fixed action')
        state.reviews.push(input.details)
        return {
          selected: { app: 'Sky', window: 'Review', answer: 'Reviewed' },
          perform: async () => {
            throw new Error('no dispatch')
          },
          close: () => {},
        }
      },
      open: async (input) => {
        const app = input.app ?? 'Catalog'
        state.windows.push(app)
        state.visual.push(input.visual)
        let token = ''
        let pending: DesktopCommand | undefined
        return {
          disconnected: state.disconnected.signal,
          observe: async (): Promise<Observation> => {
            state.reads++
            token = crypto.randomUUID()
            const controls: Control[] = [
              {
                ref: 1,
                enabled: true,
                role: 'AXTextField',
                label: state.label,
                actions: ['replace'],
                value: state.query,
              },
            ]
            if (state.query)
              controls.push({
                ref: 2,
                enabled: true,
                role: 'AXRow',
                label: state.query,
                selected: state.selected,
                actions: ['select'],
              })
            if (state.fault === 'foreground') {
              controls[0]!.focused = state.selected
              controls[0]!.actions = ['click']
            }
            if (app === 'Organizer')
              controls.splice(0, controls.length, {
                ref: 1,
                label: 'Show archived',
                role: 'AXCheckBox',
                value: state.selected ? '1' : '0',
                enabled: true,
                actions: ['press'],
              })
            if (app === 'Inventory')
              controls.splice(
                0,
                controls.length,
                {
                  ref: 1,
                  enabled: true,
                  role: 'AXStaticText',
                  label: 'SKU',
                  value: state.fault === 'changed' && state.reads > 1 ? 'Other' : 'Atlas',
                  actions: [],
                },
                { ref: 2, enabled: true, role: 'AXStaticText', label: 'Unrelated', value: 'Sample', actions: [] },
              )
            if (state.fault === 'ambiguous') controls.push({ ...controls[0]!, ref: 3 })
            return {
              app,
              bundle: 'example.' + app,
              scope: digest(app),
              window: 'Library',
              configuration: 'Test',
              controls,
              token,
              truncated: false,
            }
          },
          prepare: async (id, command) => {
            if (id !== token) throw new Error('wrong observation')
            state.prepared++
            if (state.fault === 'stale' && state.prepared === 1) return 'stale'
            pending = command
            return 'ready'
          },
          dispatch: async (attempt) => {
            if (!pending) throw new Error('not approved')
            state.actions.push(attempt)
            if (state.fault === 'nothing') return
            if (pending.verb === 'press') state.selected = !state.selected
            if (pending.verb === 'replace') state.query = pending.text!
            if (pending.verb === 'select' || pending.verb === 'click') state.selected = true
            pending = undefined
            if (state.fault === 'lost') throw new Error('reply lost')
          },
          close: () => {
            state.closed++
          },
        }
      },
    },
    planner: async ({ view }) => (view.controls.length === 1 ? first : view.controls[1]?.selected ? finish : choose),
  }
  return { host, state }
}

test('one natural language task uses the Sky reasoning model again after each effect', async () =>
  fixture(async ({ host, state }) => {
    const answers = [first, choose, finish]
    const model = new MockLanguageModelV3({
      doGenerate: answers.map((d) => ({
        content: [{ type: 'text' as const, text: JSON.stringify(d) }],
        finishReason: { unified: 'stop' as const, raw: 'stop' },
        warnings: [],
        usage: {
          inputTokens: { total: 3, noCache: 3, cacheRead: 0, cacheWrite: 0 },
          outputTokens: { total: 1, text: 1, reasoning: 0 },
        },
      })),
    })
    host.planner = desktopPlanner(() => ({ model }))
    const result = await runComputerTask(request, host)
    const prompts = model.doGenerateCalls.map((c) => JSON.stringify(c.prompt))
    assert({
      given: 'a search field and a result that only appears after replacement',
      should: 'plan from fresh controls, verify both steps and cite the actual selected row',
      actual: [
        result.outcome,
        result.report,
        state.actions.length,
        new Set(state.actions).size,
        prompts.length,
        prompts[1]?.includes('AXRow'),
        result.verified.length,
        state.closed,
      ],
      expected: ['completed', 'Catalog — Library. Atlas (selected)', 2, 2, 3, true, 3, 1],
    })
    const folder = path.join(host.directory!, 'operations')
    for (const file of await readdir(folder))
      if (file.endsWith('.json')) {
        const body = await readFile(path.join(folder, file), 'utf8')
        assert({
          given: 'a persisted attempt',
          should: 'omit window text and model input',
          actual: /Atlas|Catalog|Search/.test(body),
          expected: false,
        })
      }
  }))

test('an uncertain dispatch can be reconciled by observation after a restart', async () =>
  fixture(async ({ host, state }) => {
    state.fault = 'lost'
    const lost = await runComputerTask(request, host)
    state.fault = ''
    const resumed = await runComputerTask({ ...request, goals: [goal] }, { ...host, callId: 'b' })
    assert({
      given: 'a private driver applies an action but loses its reply',
      should: 'preserve the pending id and verify it before the next step without repeating it',
      actual: [
        lost.outcome,
        lost.unresolved?.length,
        resumed.outcome,
        resumed.verified[0]?.operation === lost.unresolved?.[0]?.operation,
        state.actions.length,
      ],
      expected: ['partial', 1, 'completed', true, 2],
    })
  }))

test('an acknowledgment alone cannot verify a desktop edit', async () =>
  fixture(async ({ host, state }) => {
    state.fault = 'nothing'
    const a = await runComputerTask(request, host)
    const b = await runComputerTask(request, { ...host, callId: 'second' })
    assert({
      given: 'the requested value never appeared',
      should: 'hold the second task without a second dispatch',
      actual: [a.outcome, b.outcome, b.unresolved, state.actions.length],
      expected: ['partial', 'partial', a.unresolved, 1],
    })
  }))

test('stale, ambiguous and invented references cannot reach the app', async () =>
  fixture(async ({ host, state }) => {
    state.fault = 'ambiguous'
    const dup = await runComputerTask(request, host)
    state.fault = 'stale'
    const fake = await runComputerTask(request, { ...host, planner: async () => ({ ...first, ref: 120 }) })
    const forged = await runComputerTask(request, { ...host, planner: async () => ({ ...first, approved: true }) })
    const late = await runComputerTask(request, host)
    assert({
      given: 'ambiguous, fabricated and replaced controls',
      should: 'replan on stale state, never accept a forged grant',
      actual: [dup.success, fake.success, forged.success, late.success, state.prepared, state.actions.length],
      expected: [false, false, false, true, 3, 2],
    })
  }))

test('a paused model cannot resume desktop input after cancellation', async () =>
  fixture(async ({ host, state }) => {
    const start = Promise.withResolvers<PlannerInput>()
    const stalled = Promise.withResolvers<unknown>()
    const controller = new AbortController()
    const task = runComputerTask(request, {
      ...host,
      signal: controller.signal,
      planner: async (input) => {
        start.resolve(input)
        return stalled.promise
      },
    })
    await start.promise
    controller.abort()
    const result = await task
    stalled.resolve(first)
    assert({
      given: 'stop during reasoning',
      should: 'close the session immediately and ignore late input',
      actual: [result.outcome, state.closed, state.actions.length],
      expected: ['partial', 1, 0],
    })
  }))
test('goals and capabilities are enforced by the host, independently of model replies', async () =>
  fixture(async ({ host, state }) => {
    const rejected: boolean[] = []
    const checks: unknown[] = [
      { kind: 'act', ref: 1, verb: 'replace', text: 'Atlas' },
      { ...first, verb: 'press', after: goal, text: undefined },
      { ...first, verb: 'click', text: undefined },
      { ...first, verb: 'shell' },
      { kind: 'finish', refs: [1] },
    ]
    for (const answer of checks) {
      const result = await runComputerTask(request, { ...host, planner: async () => answer })
      rejected.push(result.success)
    }
    const attempt = await runComputerTask({ ...request, mode: 'inspect' }, { ...host, planner: async () => first })
    const final = await runComputerTask({ ...request, goals: [{ label: 'Other', selected: true }] }, host)
    assert({
      given: 'missing goals, unavailable or fabricated verbs and a different caller-specified final result',
      should: 'keep read-only tasks passive and preserve verified progress when completion is unsupported',
      actual: [rejected, attempt.outcome, final.outcome, state.actions.length, final.verified.length],
      expected: [[false, false, false, false, false], 'blocked', 'partial', 2, 2],
    })
  }))

test('a checked value can cross a picker boundary but the first grant cannot', async () =>
  fixture(async ({ state, host }) => {
    const inputs: string[] = []
    host.planner = async ({ view, history }) => {
      if (view.app === 'Inventory') return { kind: 'switch', app: 'Catalog', refs: [1] }
      if (view.controls.length === 1) {
        inputs.push(history.join(' '), String(state.closed))
        return { ...first, text: history.join(' ').match(/SKU = (\w+)/)?.[1] }
      }
      return state.selected ? finish : choose
    }
    const task = { ...request, app: 'Inventory', objective: 'Select the catalog result for the inventory SKU.' }
    state.fault = 'changed'
    const changed = await runComputerTask(task, host)
    state.fault = ''
    const ok = await runComputerTask(task, host)
    assert({
      given: 'a changed source followed by a new run with a stable inventory value',
      should: 'release the first selection before carrying only the fresh SKU to a new window',
      actual: [
        changed.outcome,
        ok.outcome,
        state.windows,
        state.closed,
        inputs[0]?.includes('Unrelated'),
        inputs[1],
        state.query,
        ok.verified.length,
      ],
      expected: ['blocked', 'completed', ['Inventory', 'Inventory', 'Catalog'], 3, false, '2', 'Atlas', 4],
    })
  }))

test('the operator checks a satisfied goal without clicking it again', async () =>
  fixture(async ({ state, host }) => {
    state.query = 'Atlas'
    state.selected = true
    const ok = await runComputerTask(request, { ...host, planner: async () => ({ ...finish, goals: [goal] }) })
    assert({
      given: 'the requested selection already exists',
      should: 'verify a fresh view and send no input',
      actual: [ok.success, state.reads, state.actions.length],
      expected: [true, 2, 0],
    })
  }))

test('physical control requires a healthy session and its own mode', async () =>
  fixture(async ({ host, state }) => {
    const focus = { label: 'Search', focused: true }
    const ready = { kind: 'act', verb: 'click', ref: 1, after: focus, goals: [focus] }
    state.fault = 'foreground'
    host.permissions = () => ({ inspect: true, operator: true, background: true, foreground: true, visual: true })
    host.planner = async ({ view }) => (view.controls[0]?.focused ? { kind: 'finish', refs: [1] } : ready)
    const denied = await runComputerTask(request, host)
    const allowed = await runComputerTask({ ...request, mode: 'foreground', visual: true }, host)
    const started = Promise.withResolvers<void>()
    const late = Promise.withResolvers<unknown>()
    const running = runComputerTask(
      { ...request, mode: 'foreground' },
      {
        ...host,
        planner: async () => {
          started.resolve()
          return late.promise
        },
      },
    )
    await started.promise
    state.disconnected.abort()
    const stopped = await running
    late.resolve(ready)
    assert({
      given: 'a click in background mode, foreground navigation and takeover during model inference',
      should: 'issue only one checked click and use visual recognition only when requested',
      actual: [denied.outcome, allowed.success, stopped.success, state.visual, state.actions.length, state.closed],
      expected: ['blocked', true, false, [false, true, false], 1, 3],
    })
  }))
test('visual capability is checked again before input', async () =>
  fixture(async ({ host, state }) => {
    const options = { ...request, visual: true }
    const off = await runComputerTask(options, host)
    let enabled = true
    host.permissions = () => ({ inspect: true, background: true, operator: true, visual: enabled })
    host.planner = async () => {
      enabled = false
      return first
    }
    const revoked = await runComputerTask(options, host)
    assert({
      given: 'a disabled feature and permission withdrawn mid-plan',
      should: 'stop before preparation',
      actual: [off.success, revoked.success, state.closed, state.prepared],
      expected: [false, false, 1, 0],
    })
  }))

const replay = {
  ...request,
  objective: 'Find the requested row',
  procedure: 'CatalogLookup',
  version: 1,
  inputs: ['Widget'],
}
test('reviewed procedures use fresh controls and new text without a model call', async () =>
  fixture(async ({ host, state }) => {
    host.permissions = () => ({ inspect: true, background: true, operator: true, procedures: true })
    const saved = await runComputerTask({ ...request, saveAs: replay.procedure }, host)
    const json = await readFile(path.join(host.directory!, 'procedures', replay.procedure, '1.json'), 'utf8')
    state.query = ''
    state.selected = false
    let calls = 0
    host.planner = async () => {
      calls++
      throw new Error('No reasoning required')
    }
    const attempt = await runComputerTask(replay, host)
    const preview = await runComputerTask({ ...replay, mode: 'inspect' }, host)
    const changed = await runComputerTask({ ...replay, inputs: ['Changed'] }, host)
    const observed = state.actions.length
    const ran = await runComputerTask(replay, { ...host, callId: 'again' })
    const repeated = await runComputerTask(replay, host)
    const procedures = new Procedures(host.directory!)
    const [record] = await procedures.list()
    await procedures.disable(replay.procedure, 1)
    const off = await runComputerTask({ ...replay, mode: 'inspect' }, host)
    assert({
      given: 'a verified search and selection and a new input',
      should:
        'bind one preview, check each real effect without planning, and keep private values and refs out of storage',
      actual: [
        saved.success,
        state.reviews[0]?.includes('input 1'),
        /Atlas|Search|ref"|token|Widget/.test(json),
        attempt.success,
        preview.success,
        changed.success,
        observed,
        ran.success,
        ran.verified.length,
        state.query,
        state.selected,
        calls,
        state.actions.length,
        repeated.success,
        record?.successes,
        off.success,
      ],
      expected: [true, true, false, false, true, false, 2, true, 4, 'Widget', true, 0, 4, false, 1, false],
    })
  }))
test('repair a changed step only after a fresh reviewed run', async () =>
  fixture(async ({ host, state }) => {
    host.permissions = () => ({ inspect: true, background: true, operator: true, procedures: true })
    const run = () => runComputerTask({ ...request, saveAs: replay.procedure }, host)
    state.fault = 'decline'
    const declined = await run()
    const store = new Procedures(host.directory!)
    const empty = (await store.list()).length
    state.query = ''
    state.selected = false
    state.fault = ''
    await run()
    state.label = 'Find'
    state.query = ''
    state.selected = false
    const before = state.actions.length
    const invalid = await runComputerTask({ ...replay, mode: 'inspect' }, host)
    await runComputerTask({ ...replay, mode: 'inspect' }, host)
    const delta = state.actions.length - before
    const repair = await run()
    const versions = await store.list()
    assert({
      given: 'a declined save, then two failed matches on the first control',
      should: 'preserve verified changes, disable drifted replay and keep both versions after the reviewed repair',
      actual: [
        declined.outcome,
        empty,
        invalid.report.includes('Step 1'),
        delta,
        repair.success,
        state.reviews[1]?.includes('Change step 1'),
        state.reviews[1]?.includes('Keep step 2'),
        versions.map((v) => [v.version, v.ready]),
      ],
      expected: [
        'partial',
        0,
        true,
        0,
        true,
        true,
        true,
        [
          [2, true],
          [1, false],
        ],
      ],
    })
  }))

test('the planner sees only the requested field value for the next decision', async () =>
  fixture(async ({ host, state }) => {
    const seen: string[][] = []
    host.planner = async ({ view }) => {
      seen.push(view.controls.flatMap((c) => (c.value ? [c.value] : [])))
      if (seen.length === 1) return { kind: 'read', refs: [1] }
      return { kind: 'finish', refs: [1] }
    }
    const result = await runComputerTask(
      { ...request, app: 'Inventory', mode: 'inspect', objective: 'Which SKU is shown?' },
      host,
    )
    assert({
      given: 'a window with an unrelated field',
      should: 'recheck and reveal the requested field only',
      actual: [result.report, seen, state.reads, state.actions.length],
      expected: ['Inventory — Library. SKU = Atlas', [[], ['Atlas']], 3, 0],
    })
  }))

test('the same requested change keeps its operation identity across chats and separates attempts', async () =>
  fixture(async ({ host, state }) => {
    const lookup = async (callId: string) =>
      runComputerTask(
        { ...request, objective: 'Set the field to Atlas.' },
        {
          ...host,
          callId,
          planner: async ({ history }) =>
            history.length ? { kind: 'finish', refs: [1] } : { ...first, goals: [{ label: 'Search', value: 'Atlas' }] },
        },
      )
    const a = await lookup('a')
    state.query = ''
    const b = await lookup('b')
    assert({
      given: 'a verified change followed by the same request after a manual reset',
      should: 'only issue a new attempt after a new authorization, keeping a stable operation ID',
      actual: [
        a.success,
        b.success,
        a.verified[0]?.operation === b.verified[0]?.operation,
        a.verified[0]?.attempt,
        b.verified[0]?.attempt,
        state.prepared,
      ],
      expected: [true, true, true, 1, 2, 2],
    })
  }))

test('a checkbox in a second kind of native app can be checked and replayed', async () =>
  fixture(async ({ host, state }) => {
    const checked = { label: 'Show archived', role: 'AXCheckBox', value: '1' }
    const finish = { kind: 'finish', refs: [1] }
    const task = { ...request, app: 'Organizer', objective: 'Show archived items.', saveAs: 'ShowArchived' }
    const saved = await runComputerTask(task, {
      ...host,
      permissions: () => ({ operator: true, background: true, inspect: true, procedures: true }),
      planner: async ({ view }) =>
        view.controls[0]?.value === '1'
          ? finish
          : { kind: 'act', ref: 1, verb: 'press', goals: [checked], after: checked },
    })
    const replay = { ...task, saveAs: undefined, procedure: task.saveAs, version: 1 }
    const fresh = {
      ...host,
      callId: 'second',
      permissions: () => ({ operator: true, background: true, inspect: true, procedures: true }),
      planner: async () => {
        throw new Error('Replay must resolve the actual control')
      },
    }
    state.selected = false
    const preview = await runComputerTask({ ...replay, mode: 'inspect' }, fresh)
    const verified = await runComputerTask(replay, fresh)
    assert({
      given: 'a checkbox that reports numeric state and supplies the press capability',
      should: 'verify the checked value after the initial action and a fresh preview and replay',
      actual: [saved.success, preview.success, verified.success, state.selected, state.actions.length],
      expected: [true, true, true, true, 2],
    })
  }))
