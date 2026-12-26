import { assert, test } from '#test'
import { MODEL_TASKS } from '#universal/ai/tasks.ts'
import { PlainDate } from '#universal/dates/nbdt/mod.ts'
import { applyExplicitEdits, resolveAutomationSetup } from './setup.ts'
import type { AutomationCommand, AutomationSetupRequest, ExistingAutomationSummary } from './setupTypes.ts'

const CATALOG: AutomationCommand[] = ['journal', 'notes'].map((name) => ({
  name: `recap:${name}`,
  description: `Recap saved ${name} activity.`,
  source: 'local',
  flags: [
    { name: 'day', kind: 'arg', type: 'plainDate', description: 'Day to recap' },
    { name: 'no-editor', kind: 'flag', type: 'bool', description: 'Leave editor closed' },
  ],
}))

const EXISTING: ExistingAutomationSummary[] = [
  {
    name: 'morning-recaps',
    run: 'recap:journal, recap:notes',
    commands: [
      { run: 'recap:journal', args: { day: 'yesterday', noEditor: true } },
      { run: 'recap:notes', args: { day: 'yesterday', noEditor: true } },
    ],
    trigger: 'EVERY-WEEKDAY 07:00',
    frame: 'local',
    state: 'active',
    brief: 'Prepare weekday morning recaps.',
  },
]

test('automation-setup is registered in Settings AI tasks', () => {
  const registered = MODEL_TASKS.find((task) => task.id === 'automation-setup')
  assert({
    given: 'the shared AI task registry',
    should: 'register automation-setup with a clear label and default role',
    actual: [Boolean(registered), registered?.label, registered?.role],
    expected: [true, 'Automation setup', 'reasoning'],
  })
})

test('resolveAutomationSetup - complete request skips unnecessary questions and links overlapping routines', async () => {
  const request: AutomationSetupRequest = {
    request: "Prepare yesterday's recaps every weekday at 7am.",
    answers: [],
    sources: { include: [], exclude: [], setupOnly: [] },
    edited: [],
  }
  const response = await resolveAutomationSetup(
    request,
    {
      destination: 'automation',
      understanding: 'Run yesterday’s installed recap commands every weekday at 7:00.',
      reply: 'Morning Recaps already covers this schedule; you can reuse it or turn on a separate routine.',
      setup: {
        name: 'weekday-recaps',
        commands: CATALOG.map((cmd) => ({ run: cmd.name, args: { day: 'yesterday', noEditor: true } })),
        at: ['EVERY-WEEKDAY 07:00'],
        brief: 'Prepare yesterday’s recaps every weekday morning.',
      },
      gaps: [],
      relatedNames: [{ name: 'morning-recaps', overlap: 'Already runs these recap commands on weekdays at 7:00.' }],
      question: null,
    },
    { today: new PlainDate('2025-03-15'), commands: CATALOG, existing: EXISTING },
  )

  assert({
    given: 'a complete weekday recap request matching existing commands',
    should: 'return a ready validated proposal with no open question and list the overlapping routine',
    actual: [
      response.ready,
      response.question,
      response.gaps.length,
      response.proposal?.name,
      response.proposal?.trigger,
      response.related.map((item) => item.name),
    ],
    expected: [true, null, 0, 'weekday-recaps', 'EVERY-WEEKDAY 07:00', ['morning-recaps']],
  })
})

test('resolveAutomationSetup - rejects invented commands as explicit capability gaps without falling back', async () => {
  const request: AutomationSetupRequest = {
    request: 'Monitor three supplier SLA pages every hour and diff changes.',
    answers: [],
    sources: { include: [], exclude: [], setupOnly: [] },
    edited: [],
  }
  const response = await resolveAutomationSetup(
    request,
    {
      destination: 'automation',
      understanding: 'Check supplier status pages hourly and record SLA wording diffs.',
      reply: 'No installed command can fetch and diff supplier SLA pages yet.',
      setup: {
        name: 'supplier-sla-watch',
        commands: [{ run: 'supplier:sla:diff', args: {} }],
        every: '1h',
        brief: 'Watch supplier SLA pages.',
      },
      gaps: [],
      relatedNames: [],
      question: null,
    },
    { today: new PlainDate('2025-03-15'), commands: CATALOG, existing: [] },
  )

  assert({
    given: 'a model output referencing a non-existent command',
    should: 'discard the invalid proposal and surface an explicit missing-command gap',
    actual: [response.ready, response.proposal, response.gaps.map((gap) => gap.kind)],
    expected: [false, null, ['missing-command']],
  })
})

test('applyExplicitEdits - preserves owner-edited schedule and brief across rebuilds', () => {
  const proposed = {
    name: 'weekday-recaps',
    commands: [{ run: 'recap:journal', args: { day: 'yesterday' } }],
    at: ['EVERY-WEEKDAY 07:00'],
    brief: 'Model generated brief.',
  }
  const edited = applyExplicitEdits(
    proposed,
    {
      ...proposed,
      at: ['EVERY-WEEKDAY 08:15'],
      brief: 'Owner customized brief.',
    },
    ['schedule', 'brief'],
  )

  assert({
    given: 'a regenerated proposal after the owner explicitly edited schedule and brief',
    should: 'keep the owner’s edited schedule and brief instead of reverting to 07:00',
    actual: [edited.at, edited.brief],
    expected: [['EVERY-WEEKDAY 08:15'], 'Owner customized brief.'],
  })
})
