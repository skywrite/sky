import { ROLES, taskProfile } from '#shared/ai/models.ts'
import { assert, test } from '#test'
import { MODEL_TASKS } from '#universal/ai/tasks.ts'
import { PlainDateTime } from '#universal/dates/nbdt/mod.ts'
import { buildMomentTagBody } from './enrichTags.ts'

test('moment-tags task is registered under Settings → AI → Models → By Task and honors role/preset overrides', () => {
  const baseAi = { models: { strong: '', fast: '', transcription: '' } }
  const registered = MODEL_TASKS.find((task) => task.id === 'moment-tags')
  const defaultProfile = taskProfile('moment-tags', baseAi)
  const overriddenRole = taskProfile('moment-tags', {
    ...baseAi,
    taskAssignments: { 'moment-tags': { kind: 'role', value: 'fast' } },
  })
  const overriddenPreset = taskProfile('moment-tags', {
    ...baseAi,
    taskAssignments: { 'moment-tags': { kind: 'preset', value: 'default-opus-5.6' } },
  })
  const resetProfile = taskProfile('moment-tags', { ...baseAi, taskAssignments: {} })

  assert({
    given: 'the moment-tags task registration with default, overridden role, pinned preset, and reset assignments',
    should: 'default to Balanced, follow role or preset changes immediately, and restore default when reset',
    actual: {
      found: Boolean(registered),
      defaultRole: registered?.role,
      defaultProfile,
      overriddenRole,
      overriddenPreset,
      resetProfile,
    },
    expected: {
      found: true,
      defaultRole: 'balanced',
      defaultProfile: ROLES.balanced,
      overriddenRole: ROLES.fast,
      overriddenPreset: 'default-opus-5.6',
      resetProfile: ROLES.balanced,
    },
  })
})

test('buildMomentTagBody includes calendar date context, people, place, prose, and photo descriptions', () => {
  const body = buildMomentTagBody({
    summary: 'Fourth of July fireworks by the lake',
    when: new PlainDateTime('2026-07-04 19:30'),
    endWhen: new PlainDateTime('2026-07-04 20:45'),
    where: 'places/FR/Paris',
    who: ['Jane Doe', 'Sam Park'],
    body: 'Watched the finale from the dock.',
    items: [
      {
        sceneSummary: 'Sparklers along the wooden pier',
        caption: 'Jane and Sam holding sparklers by the water.',
        rel: ['places/FR/Paris', 'Jane Doe', 'Sam Park'],
      },
    ],
  })

  assert({
    given: 'a Moment with date range, place, people, story prose, and described photo',
    should: 'compose a clean plain-text summary for closed-menu tag classification',
    actual: {
      hasDate: body.includes('Date: Saturday, July 4, 2026 (evening)'),
      hasWho: body.includes('Who: Jane Doe, Sam Park'),
      hasWhere: body.includes('Where: places/FR/Paris'),
      hasProse: body.includes('Watched the finale from the dock.'),
      hasMediaLine: body.includes(
        '- Sparklers along the wooden pier — Jane and Sam holding sparklers by the water. (Jane Doe, Sam Park)',
      ),
    },
    expected: {
      hasDate: true,
      hasWho: true,
      hasWhere: true,
      hasProse: true,
      hasMediaLine: true,
    },
  })
})
