import { CommandResult } from '#commands/mod.ts'
import { assert, test } from '#test'
import { commandOutcome } from './commandOutcome.ts'
import { executeAutomationCommands } from './execute.ts'

test('automation outcomes distinguish a quiet pass, work, and failure', () => {
  assert({
    given: 'legacy success, explicit quiet work, and a failed command',
    should: 'preserve truthful ledger outcomes and messages',
    actual: [
      commandOutcome(CommandResult.success()),
      commandOutcome(CommandResult.success({ outcome: 'nothing' }, 'No new messages.')),
      commandOutcome(CommandResult.fail('Cannot read state', { outcome: 'acted' })),
    ],
    expected: [
      { outcome: 'acted' },
      { outcome: 'nothing', message: 'No new messages.' },
      { outcome: 'failed', message: 'Cannot read state' },
    ],
  })
})

test('A grouped Heartbeat can do other work without claiming that a pending retry succeeded', async () => {
  const result = await executeAutomationCommands(
    [
      { run: 'agent:heartbeat', args: {} },
      { run: 'sample:check', args: {} },
    ],
    async ({ run }) =>
      run === 'agent:heartbeat'
        ? commandOutcome(CommandResult.success({ outcome: 'nothing', deferred: true }, 'Waiting.'))
        : commandOutcome(CommandResult.success()),
  )
  assert({
    given: 'a deferred operation and a successful sibling in the same charter',
    should: 'preserve the action in history and the deferral for the monitor',
    actual: [result.outcome, result.deferred],
    expected: ['acted', true],
  })
})
