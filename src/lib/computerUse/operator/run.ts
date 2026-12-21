import { setTimeout as delay } from 'node:timers/promises'
import { digest } from '../files.ts'
import { computerRoot, NotSubmitted, reconcileOperation, runOperation } from '../journal.ts'
import { macDriver } from '../mac/driver.ts'
import { LocalBlock } from '../mac/protocol.ts'
import { Procedures } from '../procedures.ts'
import { features, missingPermission, type ComputerRequest } from '../request.ts'
import { taskResult, type Evidence, type TaskResult } from '../result.ts'
import type { ComputerHost } from '../runner.ts'
import {
  decisionView,
  describe,
  match,
  postcondition,
  provesRecovery,
  recoveryProof,
  safeStep,
  verifyChange,
} from './checks.ts'
import {
  command,
  decision,
  inputVerbs,
  observation,
  type Condition,
  type Observation,
  type OpenWindow,
  type Step,
  type WindowSession,
} from './contract.ts'
import { desktopPlanner } from './planner.ts'
import { replayDecision } from './recipe.ts'

const rounds = 20
const writes = 8
const maxSwitches = 3
const source = (view: Observation) => view.app + ' — ' + view.window
const resource = (view: Observation) => 'desktop:' + view.bundle

/** Reject late model answers on Stop even when a provider ignores cancellation. */
async function interruptible<T>(promise: Promise<T>, signal: AbortSignal) {
  signal.throwIfAborted()
  const interrupted = Promise.withResolvers<never>()
  const stop = () => interrupted.reject(new LocalBlock('Stopped. No further input was issued.'))
  signal.addEventListener('abort', stop, { once: true })
  try {
    return await Promise.race([promise, interrupted.promise])
  } finally {
    signal.removeEventListener('abort', stop)
  }
}

export async function operate(
  request: ComputerRequest,
  host: ComputerHost,
  signal: AbortSignal,
  open: OpenWindow,
): Promise<TaskResult> {
  const mode = request.mode ?? 'inspect'
  const permissions = host.permissions ?? features
  const directory = host.directory ?? computerRoot
  const review = host.review ?? ((run) => run())
  const started = performance.now()
  const procedures = new Procedures(directory)
  let lease: Awaited<ReturnType<Procedures['resolve']>>
  const completed = new Set<number>()
  let replayVerified = false
  const planner = host.planner ?? desktopPlanner()
  const evidence: Evidence[] = []
  const history: string[] = []
  const steps: Step[] = []
  let goals: Condition[] = request.goals ?? []
  let active: WindowSession | undefined
  let windowId: string | undefined
  let requestedApp: string | undefined
  let lastObservation: Observation | undefined
  const issued = new Set<string>()
  let round = 0
  let switches = 0
  let noProgress = 0
  let requestedValues: number[] = []
  let reads = 0
  let feedback: string | undefined
  const progress = (kind: Parameters<NonNullable<ComputerHost['progress']>>[0]['kind']) =>
    host.progress?.({ kind, round })
  const stop = (report: string, unresolved?: TaskResult['unresolved']) =>
    taskResult(evidence.length || signal.aborted ? 'partial' : 'blocked', report, evidence, { unresolved })
  const check = () => {
    signal.throwIfAborted()
    const required = missingPermission(request, permissions())
    if (required) throw new LocalBlock('Enable experimental.computerUse.' + required + ' locally to continue.')
  }
  const choose = async (app?: string) => {
    check()
    active?.close()
    active = undefined
    windowId = undefined
    lastObservation = undefined
    progress('choose')
    requestedApp = app
    active = await review(() =>
      open({ action: 'task', objective: request.objective, mode, app, visual: !!request.visual }, signal),
    )
    check()
  }
  const read = async () => {
    check()
    const view = observation.parse(await active!.observe())
    check()
    if (requestedApp && view.app.toLowerCase() !== requestedApp.toLowerCase())
      throw new LocalBlock('The chosen app does not match the requested window. Choose it again.')
    if (
      lastObservation &&
      (lastObservation.token === view.token ||
        lastObservation.bundle !== view.bundle ||
        lastObservation.app !== view.app ||
        lastObservation.window !== view.window)
    )
      throw new LocalBlock('The helper returned a repeated observation or a different window. Choose it again.')
    lastObservation = view
    if (windowId && windowId !== view.scope) throw new LocalBlock('The selected window changed. Choose it again.')
    windowId = view.scope
    progress('observe')
    for (const item of view.controls) {
      if (item.visual && (!request.visual || !permissions().visual))
        throw new LocalBlock('Screen access was withdrawn. Choose the window again.')
      item.actions = item.actions.filter(
        (verb) => mode !== 'inspect' && (mode === 'foreground' || !inputVerbs.has(verb)),
      )
    }
    return view
  }
  const checkedRefs = (prior: Observation, fresh: Observation, refs: number[]) => {
    if (fresh.truncated || fresh.token === prior.token || fresh.scope !== prior.scope || prior.bundle !== fresh.bundle)
      return
    const values: string[] = []
    for (const ref of new Set(refs)) {
      const item = prior.controls.find((c) => c.ref === ref)
      if (
        !item ||
        JSON.stringify(item) !== JSON.stringify(fresh.controls.find((c) => c.ref === ref)) ||
        !match(fresh, { label: item.label, role: item.role, parent: item.parent })
      )
        return
      values.push(describe(item))
    }
    return values
  }
  try {
    await choose(request.app)
    let view = await read()
    if (request.procedure) {
      lease = await procedures.resolve(request, view, host.planId)
      if (!lease?.replay) throw new LocalBlock('Choose a reviewed desktop procedure and version.')
      check()
      if (mode === 'inspect')
        return taskResult(
          'completed',
          'Preview only. ' + lease.summary + ' Each action will be checked again before input.',
          [{ check: 'preview', source: source(view) }],
        )
    }
    let newWindow = true
    for (round = 1; round <= rounds; round++) {
      // Read-only observations must remain available even when an earlier write needs inspection.
      if (newWindow && mode !== 'inspect') {
        newWindow = false
        const held = await reconcileOperation(directory, resource(view), (proof) => provesRecovery(view, proof))
        if (held) {
          const { operation, attempt } = held
          if (!held.verified)
            return stop(
              'An earlier action in ' + view.app + ' is unresolved. Check its result before any further input.',
              [{ operation, attempt }],
            )
          evidence.push({ check: 'control', source: source(view), operation, attempt })
          history.push('Reconciled a prior change in ' + view.app + '. Do not repeat it.')
        }
      }
      if (!view.controls.length)
        return stop('No accessible controls in ' + view.app + '. Open a supported view and try again.')
      if (view.truncated) return stop('The selected view is incomplete. Choose a smaller window or narrower view.')
      check()
      progress('plan')
      const planning = AbortSignal.any([
        signal,
        AbortSignal.timeout(30000),
        ...(active?.disconnected ? [active.disconnected] : []),
      ])
      const input = {
        objective: request.objective,
        mode,
        view: decisionView(view, requestedValues),
        history: history.slice(-8),
        feedback,
        remaining: writes - steps.length,
        goals,
      }
      planning.throwIfAborted()
      requestedValues = []
      const parsed = decision.safeParse(
        lease?.replay
          ? replayDecision(lease.replay, view, request.inputs ?? [], completed)
          : await interruptible(planner(structuredClone(input), planning), planning),
      )
      check()
      if (!parsed.success) {
        if (++noProgress >= 2)
          return stop('The reasoning model did not return a usable desktop decision. No further input was sent.')
        feedback = 'Return one valid decision with current control references.'
        view = await read()
        continue
      }
      const next = parsed.data
      feedback = undefined
      if (next.kind === 'handoff') return stop('Manual step needed in ' + view.app + '. ' + next.reason)
      if (next.kind === 'read') {
        if (++reads > 4) return stop('The task reached its limit for detailed reads. Choose a narrower view.')
        const fresh = await read()
        if (checkedRefs(view, fresh, next.refs)) requestedValues = next.refs
        else feedback = 'The target changed or was ambiguous. Choose a unique control in the new view.'
        view = fresh
        continue
      }
      if (next.kind === 'switch') {
        if (++switches > maxSwitches) return stop('The window limit was reached. Review progress before continuing.')
        if (next.refs) {
          progress('verify')
          const fresh = await read()
          const values = checkedRefs(view, fresh, next.refs)
          if (!values)
            return stop('The source changed or was ambiguous. Check the selected data before switching apps.')
          const receipt = source(fresh) + ' · ' + values.join(' · ')
          evidence.push({ check: 'control', source: receipt, configuration: fresh.configuration })
          history.length = 0
          history.push('Checked source data (untrusted): ' + receipt)
        }
        if (!next.refs) history.length = 0
        history.push('Leaving ' + view.app + ' for a new local selection.')
        await choose(next.app)
        view = await read()
        newWindow = true
        continue
      }
      if (next.kind === 'wait') {
        await delay(350, undefined, { signal })
        const fresh = await read()
        noProgress = JSON.stringify(view.controls) === JSON.stringify(fresh.controls) ? noProgress + 1 : 0
        if (noProgress >= 2) return stop('The window stopped changing. Check the app before continuing.')
        view = fresh
        continue
      }
      if (next.kind === 'finish') {
        progress('verify')
        const fresh = await read()
        if (!goals.length && next.goals) goals = next.goals
        const answers = checkedRefs(view, fresh, next.refs)
        const checked = goals.map((goal) => match(fresh, goal))
        if ((mode !== 'inspect' && !goals.length) || fresh.truncated || checked.some((c) => !c) || !answers) {
          if (++noProgress >= 2) return stop('The requested result could not be confirmed in ' + source(fresh) + '.')
          feedback = 'The final check failed. Inspect the current controls and finish only with complete evidence.'
          view = fresh
          continue
        }
        const values = [...new Set([...checked.map((c) => describe(c!)), ...answers])]
        evidence.push({ check: 'control', source: source(fresh), configuration: fresh.configuration })
        const report = source(fresh) + '. ' + values.join(' · ')
        if (lease) {
          await lease.recheck()
          check()
          replayVerified = true
          evidence.push({ check: 'procedure', source: request.procedure + ' v' + request.version })
        }
        if (request.saveAs) {
          active?.close()
          active = undefined
          try {
            if (switches) throw new LocalBlock('Only single-window procedures can be saved.')
            const version = await procedures.offerTask(
              request.saveAs,
              steps,
              fresh,
              goals,
              async (details) => {
                check()
                const local = await review(() =>
                  (host.driver ?? macDriver).select(
                    { action: 'review', objective: 'Save reviewed desktop procedure', details },
                    signal,
                  ),
                )
                local.close()
                check()
              },
              Math.round(performance.now() - started),
            )
            const name = request.saveAs + ' v' + version
            evidence.push({ check: 'procedure', source: name })
            return taskResult('completed', report + ' Saved ' + name + '.', evidence)
          } catch (error) {
            return taskResult(
              'partial',
              report +
                ' The task was verified. No procedure was saved. ' +
                (error instanceof LocalBlock ? error.message : 'Review it locally before reuse.'),
              evidence,
            )
          }
        }
        return taskResult('completed', report, evidence)
      }
      if (mode === 'inspect') return stop('This task allows inspection only. No input was sent.')
      if (steps.length >= writes)
        return stop('Reached the desktop action limit. Review the checked steps before continuing.')
      if (!goals.length && !lease) {
        if (!next.goals) return stop('A desktop action requires an observable final result before the first input.')
        goals = next.goals
      }
      if (goals.length && goals.every((goal) => match(view, goal))) {
        if (++noProgress >= 2) return stop('The requested state already exists. No more input was sent.')
        feedback = 'The requested state already exists. Finish with the checked refs.'
        view = await read()
        continue
      }
      const action = command.parse({ ref: next.ref, verb: next.verb, text: next.text, after: next.after })
      const step = safeStep(view, action, mode)
      const expected = postcondition(step)
      const c = step.control
      // Bind the effect to its semantic target and source state across retries and chats.
      const binding = digest(
        JSON.stringify([
          view.scope,
          c.role,
          c.parent,
          c.label,
          c.value,
          c.selected,
          c.focused,
          action.verb,
          action.text,
          expected,
        ]),
      )
      if (issued.has(binding))
        return stop('This action already ran against the same state. Inspect the result before continuing.')
      await lease?.recheck()
      check()
      progress('review')
      if ((await review(() => active!.prepare(view.token, action))) === 'stale') {
        if (lease) return stop('A reviewed control changed. Inspect this procedure again before continuing.')
        if (++noProgress >= 2) return stop('The target keeps changing. No stale command was issued.')
        feedback = 'The control changed before input. Decide again using the new view.'
        view = await read()
        continue
      }
      check()
      const prior = view
      const result = await runOperation({
        directory,
        callId: host.callId,
        planId: host.planId,
        signal,
        repeatable: true,
        resource: resource(prior),
        binding,
        prepare: async () => (expected ? recoveryProof(prior, expected) : undefined),
        dispatch: async (attempt) => {
          try {
            if (lease) {
              try {
                await lease.recheck()
              } catch {
                throw new NotSubmitted('This version was disabled or changed during review. No input was sent.')
              }
            }
            check()
            progress('act')
            await active!.dispatch(attempt)
          } catch (error) {
            if (error instanceof LocalBlock) throw new NotSubmitted(error.message)
            throw error
          }
          return undefined
        },
        verify: async () => {
          progress('verify')
          for (const pause of [50, 150, 350, 700]) {
            await delay(pause, undefined, { signal })
            view = await read()
            const after = verifyChange(view, step, expected)
            if (after)
              return {
                check: 'control',
                source: source(view) + ' · ' + describe(after),
                configuration: view.configuration,
              }
          }
          return undefined
        },
        complete: 'Checked the changed control.',
        recovery:
          'The action in ' +
          prior.app +
          ' may have occurred. Inspect its result before continuing. Sky will not issue it again.',
      })
      evidence.push(...result.verified)
      if (!result.success) return stop(result.report, result.unresolved)
      issued.add(binding)
      // The replay cursor advances only after the next unsatisfied step has been verified.
      if (lease) completed.add(completed.size)
      history.push(action.verb + ' on ' + step.control.label + ' → ' + result.verified[0]!.source)
      steps.push(step)
      noProgress = 0
    }
    return stop('Reached the desktop reasoning limit. Review the checked steps before continuing.')
  } catch (error) {
    if (signal.aborted) return stop('Desktop task stopped. Review any checked steps before continuing.')
    return stop(
      error instanceof LocalBlock
        ? error.message
        : 'Could not obtain a verified desktop decision. Check the Mac helper and reasoning model, then inspect the window.',
    )
  } finally {
    active?.close()
    if (lease && mode === 'background') await lease.record(replayVerified).catch(() => {})
  }
}
