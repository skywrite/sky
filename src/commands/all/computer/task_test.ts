import { spyOn } from 'bun:test'
import CommandContext from '#commands/lib/core/CommandContext.ts'
import CommandService from '#commands/lib/core/CommandService.ts'
import * as config from '#config'
import { macDriver } from '#lib/computerUse/mac/driver.ts'
import * as reasoning from '#lib/computerUse/operator/planner.ts'
import * as loader from '#shared/config/loader.ts'
import { assert, test } from '#test'
import ComputerTaskCommand from './task.ts'

test('computer:task starts with an explicit opt-in and only inspects the selected window', async () => {
  const context = CommandContext.test(config)
  const command = new ComputerTaskCommand()
  let inputs = 0
  const settings = spyOn(loader, 'readSkyConfigFile').mockReturnValue(null)
  const driver = spyOn(macDriver, 'select').mockImplementation(async () => ({
    selected: { app: 'Atlas Studio', window: 'Atlas report A', answer: 'Revision 7 (document text)' },
    perform: async () => {
      inputs++
      throw new Error('unexpected input')
    },
    close: () => {},
  }))
  const inspect = (action?: string) =>
    command.run({
      context,
      tasks: new CommandService(context),
      args: {
        objective: 'Which revision?',
        app: 'Atlas Studio',
        action,
        mode: undefined,
        visual: false,
        goals: undefined,
        inputs: undefined,
        documentId: undefined,
        revision: undefined,
        field: undefined,
        output: undefined,
        saveAs: undefined,
        procedure: undefined,
        version: undefined,
      },
      rawArgs: { _: [] },
    })
  try {
    const disabled = await inspect()
    settings.mockReturnValue({ text: '', parsed: { experimental: { computerUse: { inspect: true } } } })
    const checked = await inspect()
    const blocked = await inspect('next')
    assert({
      given: 'an owner who enabled inspection only',
      should: 'cite the chosen window and field without dispatching input or granting foreground control',
      actual: [
        disabled.status,
        checked.status,
        (checked.data as { report: string }).report,
        blocked.status,
        driver.mock.calls.length,
        inputs,
      ],
      expected: ['fail', 'success', 'Atlas Studio — Atlas report A. Revision 7 (document text)', 'fail', 1, 0],
    })
  } finally {
    settings.mockRestore()
    driver.mockRestore()
  }
})
test('the CLI delegates a natural language question without an app-specific command', async () => {
  const context = CommandContext.test(config)
  const settings = spyOn(loader, 'readSkyConfigFile').mockReturnValue({
    text: '',
    parsed: { experimental: { computerUse: { inspect: true, operator: true } } },
  })
  const planner = spyOn(reasoning, 'desktopPlanner').mockReturnValue(async () => ({ kind: 'finish', refs: [1] }))
  const session = spyOn(macDriver, 'open').mockImplementation(async () => ({
    observe: async () => ({
      app: 'Library',
      window: 'List',
      configuration: 'example',
      bundle: 'app.example',
      token: crypto.randomUUID(),
      scope: '0'.repeat(64),
      truncated: false,
      controls: [{ ref: 1, role: 'AXStaticText', label: 'Books', value: '42', enabled: true, actions: [] }],
    }),
    prepare: async () => {
      throw new Error()
    },
    dispatch: async () => {
      throw new Error()
    },
    close: () => {},
  }))
  try {
    const result = await new ComputerTaskCommand().run({
      context,
      tasks: new CommandService(context),
      args: {
        objective: 'How many books are in the list?',
        action: undefined,
        app: 'Library',
        mode: undefined,
        visual: false,
        goals: undefined,
        inputs: undefined,
        documentId: undefined,
        revision: undefined,
        field: undefined,
        output: undefined,
        saveAs: undefined,
        procedure: undefined,
        version: undefined,
      },
      rawArgs: { _: [] },
    })
    assert({
      given: 'an owner who opts into the operator',
      should: 'select a window and return the actual accessible value',
      actual: [result.status, (result.data as { report: string }).report, session.mock.calls[0]?.[0].mode],
      expected: ['success', 'Library — List. Books = 42', 'inspect'],
    })
  } finally {
    planner.mockRestore()
    settings.mockRestore()
    session.mockRestore()
  }
})
