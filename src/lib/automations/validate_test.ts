import { assert, test } from '#test'
import type { AutomationCommand } from './setupTypes.ts'
import { validateAutomationCharter } from './validate.ts'

const CATALOG: AutomationCommand[] = [
  {
    name: 'recap:journal',
    description: 'Recap saved journal activity.',
    source: 'local',
    flags: [
      { name: 'day', kind: 'arg', type: 'plainDate', description: 'Day to recap' },
      { name: 'no-editor', kind: 'flag', type: 'bool', description: 'Keep the editor closed' },
    ],
  },
  {
    name: 'report:send',
    description: 'Send a report to a named channel.',
    source: 'core',
    flags: [{ name: 'channel', kind: 'arg', type: 'string', description: 'Target channel' }],
  },
]

const VALID_CHARTER = `---
run: recap:journal
args:
  day: yesterday
  noEditor: true
at: EVERY-WEEKDAY 07:00
status: active
created: 2025-03-15
---

Prepare yesterday's journal recap on weekdays.
`

test('validateAutomationCharter - accepts a valid charter and enforces required arguments', async () => {
  const ok = await validateAutomationCharter('weekday-recaps', VALID_CHARTER, {
    commands: CATALOG,
    existingNames: new Set(['morning-brief']),
    revising: false,
    getCommandParams: async (run) =>
      run === 'recap:journal' ? { day: { optional: false }, noEditor: { optional: true } } : undefined,
  })

  const missingRequired = await validateAutomationCharter(
    'send-weekly',
    `---
run: report:send
at: EVERY-MON 09:00
status: active
created: 2025-03-15
---

Send the Monday report.
`,
    {
      commands: CATALOG,
      existingNames: new Set(),
      revising: false,
      getCommandParams: async (run) =>
        run === 'report:send' ? { channel: { optional: false, type: 'string' } } : undefined,
    },
  )

  assert({
    given: 'a valid charter and one missing a required command argument',
    should: 'accept the valid charter and reject the missing argument with a structured gap',
    actual: [
      ok.ok,
      missingRequired.ok,
      missingRequired.ok ? null : missingRequired.message,
      missingRequired.ok ? [] : missingRequired.gaps.map((gap) => gap.kind),
    ],
    expected: [true, false, 'report:send needs an argument: channel.', ['missing-argument']],
  })
})

test('validateAutomationCharter - rejects unknown commands, bad arg types, collisions, and unread keys', async () => {
  const base = {
    commands: CATALOG,
    existingNames: new Set(['weekday-recaps']),
    revising: false,
  }

  const unknownCommand = await validateAutomationCharter(
    'custom-watch',
    VALID_CHARTER.replace('recap:journal', 'custom:missing'),
    base,
  )
  const badArgType = await validateAutomationCharter(
    'bad-type',
    VALID_CHARTER.replace('noEditor: true', 'noEditor: "yes"'),
    base,
  )
  const collision = await validateAutomationCharter('weekday-recaps', VALID_CHARTER, base)
  const revisingAllowed = await validateAutomationCharter('weekday-recaps', VALID_CHARTER, {
    ...base,
    revising: true,
  })
  const unknownKey = await validateAutomationCharter(
    'bad-key',
    VALID_CHARTER.replace('status: active', 'status: active\nfoo: bar'),
    base,
  )

  assert({
    given: 'invalid charters across command, argument, name, and frontmatter rules',
    should: 'surface clear errors and allow revising an existing name',
    actual: [
      !unknownCommand.ok && unknownCommand.gaps[0]?.kind === 'missing-command',
      !badArgType.ok && badArgType.gaps[0]?.kind === 'missing-argument',
      !collision.ok && collision.message.includes('already exists'),
      revisingAllowed.ok,
      !unknownKey.ok && unknownKey.message.includes('nothing reads'),
    ],
    expected: [true, true, true, true, true],
  })
})
