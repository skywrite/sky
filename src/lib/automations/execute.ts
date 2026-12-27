import type { AutomationCommandStep } from '#shared/models/Automation/mod.ts'
import type { AutomationOutcome as Outcome } from './commandOutcome.ts'

export interface ExecuteAutomationOptions {
  /**
   * Keep dependent work together: stop immediately after a failure so an
   * upstream error (such as a failed source read) cannot trigger a downstream
   * draft or publish step.
   */
  dependent?: boolean
  /**
   * When true alongside `dependent`, also stop a chain if an upstream step
   * yields a quiet pass (`nothing`) so downstream steps do not act on empty work.
   */
  stopOnNothing?: boolean
}

/**
 * One automation, one outcome.
 * Independent commands continue after a failure by default; dependent chains
 * abort remaining steps immediately on failure.
 */
export async function executeAutomationCommands(
  commands: readonly AutomationCommandStep[],
  invoke: (command: AutomationCommandStep) => Promise<Outcome>,
  options?: ExecuteAutomationOptions,
): Promise<Outcome> {
  const dependent = Boolean(options?.dependent)
  const stopOnNothing = Boolean(options?.stopOnNothing)
  const results: (Outcome & { run: string; skipped?: boolean })[] = []

  for (let index = 0; index < commands.length; index++) {
    const command = commands[index]!
    let result: Outcome
    try {
      result = await invoke(command)
    } catch (error) {
      result = { outcome: 'failed', message: error instanceof Error ? error.message : String(error) }
    }
    results.push({ run: command.run, ...result })

    if (dependent && result.outcome === 'failed') {
      for (const remaining of commands.slice(index + 1)) {
        results.push({
          run: remaining.run,
          outcome: 'nothing',
          skipped: true,
          message: `skipped after ${command.run} failed`,
        })
      }
      break
    }

    if (dependent && stopOnNothing && result.outcome === 'nothing') {
      for (const remaining of commands.slice(index + 1)) {
        results.push({
          run: remaining.run,
          outcome: 'nothing',
          skipped: true,
          message: `skipped because ${command.run} had nothing to pass on`,
        })
      }
      break
    }
  }

  if (commands.length === 1 && results[0]) {
    const { run: _run, skipped: _skipped, ...result } = results[0]
    return result
  }

  return {
    ...(results.some((result) => result.deferred) && { deferred: true }),
    outcome: results.some((result) => result.outcome === 'failed')
      ? 'failed'
      : results.some((result) => result.outcome === 'acted')
        ? 'acted'
        : 'nothing',
    message: results
      .map(({ run, outcome, skipped, message }) =>
        skipped
          ? `${run}: skipped${message ? ` — ${message}` : ''}`
          : `${run}: ${outcome}${message ? ` — ${message}` : ''}`,
      )
      .join('\n'),
  }
}
