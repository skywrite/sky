import { spyOn } from 'bun:test'
import { agentTaskModel } from '#lib/agents/work/ai.ts'
import { aiModelForTask, aiModelId, getRoles, getTaskAssignments, ROLES, taskProfile } from '#shared/ai/models.ts'
import * as config from '#shared/config/loader.ts'
import { assert, test } from '#test'
import { TASK_GROUPS } from '#universal/ai/tasks.ts'

const agent = { name: 'Atlas', role: 'Research' }
const neon = 'default-gemini-4-neon'

test('Agent language roles and tasks inherit Neon High on creation and upgrade', () => {
  const settings = spyOn(config, 'readSkyConfigFile').mockReturnValue({ text: '{}', parsed: { agent } })
  try {
    const tasks = TASK_GROUPS.find((group) => group.label === 'Agents')!.tasks
    const assigned = tasks.filter(({ id }) => id !== 'agent-codex').map(({ id }) => taskProfile(id))
    const models = [
      agentTaskModel('agent-turn'),
      agentTaskModel('agent-supervise'),
      agentTaskModel('agent-feedback'),
      agentTaskModel('agent-request-review'),
      agentTaskModel('agent-verify'),
      aiModelForTask('agent-updates'),
    ]
    assert({
      given: 'an agent notebook with no saved AI settings',
      should: 'use Neon High for Sky and Pi, and Astra for native Codex',
      actual: [
        [...new Set(Object.values(getRoles()))],
        [...new Set(assigned)],
        taskProfile('agent-codex'),
        aiModelId('vision'),
        models.map(({ providerOptions }) => providerOptions?.google?.thinkingConfig),
      ],
      expected: [
        [neon],
        [neon],
        'default-gpt-6.3-astra',
        'gemini-4-neon',
        models.map(() => ({ thinkingLevel: 'high' })),
      ],
    })

    const modelsConfig = { strong: 'default-opus-5.6', fast: 'default-haiku-5.5', transcription: 'default-whisper' }
    settings.mockReturnValue({
      text: '{}',
      parsed: {
        agent,
        ai: {
          models: modelsConfig,
          roles: { reasoning: 'default-opus-5.6' },
          taskAssignments: {
            'agent-coding': { kind: 'preset', value: 'default-haiku-5.5' },
            'agent-turn': { kind: 'role', value: 'balanced' },
          },
        },
      },
    })
    const selection = () => [taskProfile('agent-supervise'), taskProfile('agent-coding'), taskProfile('agent-turn')]
    const edited = selection()
    settings.mockReturnValue({ text: '{}', parsed: { agent, ai: { models: modelsConfig } } })
    const reset = selection()
    settings.mockReturnValue({ text: '{}', parsed: {} })
    assert({
      given: 'a role override and task pins, then a reset and a switch to a personal notebook',
      should: 'follow edits on the next call, fall back to Neon, and keep personal defaults independent',
      actual: [edited, reset, getRoles()],
      expected: [['default-opus-5.6', 'default-haiku-5.5', neon], [neon, neon, neon], ROLES],
    })
  } finally {
    settings.mockRestore()
  }
})

test('Agent turn settings preserve an existing pin and replace both legacy controls', () => {
  const chat = { kind: 'role', value: 'balanced' } as const
  const heartbeat = { kind: 'role', value: 'reasoning' } as const
  const current = { kind: 'preset', value: neon } as const
  const old = { 'agent-chat': chat, 'agent-heartbeat': heartbeat }
  const resolve = (pins: Record<string, typeof chat | typeof heartbeat | typeof current>) =>
    getTaskAssignments({ taskAssignments: pins } as Parameters<typeof getTaskAssignments>[0])
  assert({
    given: 'an older installation with one or both agent model pins and then an explicit new choice',
    should: 'share the saved conversation choice unless the owner has selected a new model for all turns',
    actual: [
      resolve({ 'agent-heartbeat': heartbeat }),
      resolve(old),
      resolve({ ...old, 'agent-turn': current }),
      resolve({}),
    ],
    expected: [{ 'agent-turn': heartbeat }, { 'agent-turn': chat }, { 'agent-turn': current }, {}],
  })
})
