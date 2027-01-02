import { spyOn } from 'bun:test'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import * as path from 'node:path'
import { MockLanguageModelV4 } from 'ai/test'
import * as entities from '#commands/all/ai/context/_entityContext.ts'
import { renderChatSystemPrompt } from '#commands/lib/chat/systemPrompt.ts'
import { agentTaskModel, assessAssignment, planInitiative, replyToOwner, reviewRequests } from '#lib/agents/work/ai.ts'
import type { AssignmentChecks } from '#lib/agents/work/assignmentChecks.ts'
import { modelAnswers, probeModel } from '#lib/agents/work/modelCheck.ts'
import * as models from '#shared/ai/models.ts'
import * as config from '#shared/config/loader.ts'
import type { SkyConfig } from '#shared/config/types.ts'
import ChatEngine from '#shared/models/Chat/ChatEngine/mod.ts'
import * as memory from '#shared/models/Memory/mod.ts'
import * as prompts from '#shared/prompts/load.ts'
import { assert, test } from '#test'
import { chatStep } from '#test/agentChatModel.ts'
import { superviseAssignment } from '#test/legacyWork/assignmentLoop.ts'
import { draftAssignment } from '#test/legacyWork/draft.ts'
import { MODEL_TASKS } from '#universal/ai/tasks.ts'
import { withAgentAutonomy } from './autonomyPrompt.ts'
import * as broker from './broker/client.ts'
import { readOnly } from './folders/protocol.ts'
import * as terminal from './terminal/mod.ts'

const agent = { name: 'Atlas', role: 'Writer' }

test('managed agent Chat reads a trip through the broker without starting work', async () => {
  const input = { from: '2030-05-01', through: '2030-05-01', timezone: 'UTC' }
  const model = new MockLanguageModelV4({
    doStream: [chatStep({ name: 'calendar_search', input }), chatStep('Checked.')],
  })
  const select = spyOn(models, 'aiModel').mockReturnValue({ model })
  const guest = spyOn(terminal, 'terminalGuest').mockReturnValue(true)
  const request = spyOn(broker, 'requestBroker').mockResolvedValue({
    ok: true,
    message: 'Read.',
    calendar: {
      calendars: [],
      warnings: [],
      events: [
        {
          calendar: 'sample',
          event: 'leg',
          title: 'Flight AB123',
          busy: false,
          allDay: false,
          start: '2030-05-01T06:00:00Z',
          end: '2030-05-01T13:00:00Z',
          status: 'confirmed',
          type: 'fromGmail',
        },
      ],
    },
  })
  try {
    const answer = await replyToOwner({ message: 'Are my flights on the calendar?' }, AbortSignal.timeout(5000))
    const result = model.doStreamCalls[1]?.prompt.find((part) => part.role === 'tool')
    assert({
      given: 'a managed agent answering a calendar question',
      should: 'make a single read with the supplied range and show the model the nonblocking flight',
      actual: [
        answer.intent,
        request.mock.calls.map(([body]) => body),
        JSON.stringify(result).includes('Flight AB123'),
      ],
      expected: ['reply', [{ op: 'calendar', request: { ...input, op: 'calendar.search' } }], true],
    })
  } finally {
    request.mockRestore()
    guest.mockRestore()
    select.mockRestore()
  }
})

test('managed agent Chat can check folder access without reading a file or starting an assignment', async () => {
  const lookup = () => chatStep({ name: 'list_linked_folders', input: {} })
  const reply = () => chatStep('Checked.')
  const model = new MockLanguageModelV4({
    doStream: [lookup(), reply(), lookup(), reply(), lookup(), reply(), reply()],
  })
  const select = spyOn(models, 'aiModel').mockReturnValue({ model })
  const guest = spyOn(terminal, 'terminalGuest').mockReturnValue(true)
  const request = spyOn(broker, 'requestBroker')
    .mockResolvedValueOnce({
      ok: true,
      message: '',
      folders: [{ id: 'private-id', name: 'Samples', access: readOnly }],
    })
    .mockResolvedValueOnce({ ok: true, message: '', folders: [] })
    .mockResolvedValue({ ok: false, message: 'Broker unavailable.' })
  const check = () => replyToOwner({ message: 'Is my folder linked?' }, AbortSignal.timeout(5000))
  const result = (step: number) =>
    JSON.stringify(model.doStreamCalls[step]?.prompt.find((part) => part.role === 'tool'))
  try {
    const linked = await check()
    await check()
    await check()
    guest.mockReturnValue(false)
    await check()
    assert({
      given: 'a link, an empty list, a failed check and a non-guest chat',
      should: 'show only live names and access, distinguish failures and keep the lookup guest-only',
      actual: [
        linked.intent,
        request.mock.calls.map(([input]) => input),
        result(1).includes('Samples'),
        result(1).includes('trash'),
        result(1).includes('private-id'),
        result(3).includes('folders'),
        result(3).includes('Samples'),
        result(5).includes('Could not verify'),
        model.doStreamCalls[6]?.tools?.some((tool) => tool.name === 'list_linked_folders') ?? false,
      ],
      expected: [
        'reply',
        [{ op: 'folders' }, { op: 'folders' }, { op: 'folders' }],
        true,
        true,
        false,
        true,
        false,
        true,
        false,
      ],
    })
  } finally {
    request.mockRestore()
    guest.mockRestore()
    select.mockRestore()
  }
})

test('Standing guidance follows the installation identity and the current prompt on each new chat', async () => {
  let text = await readFile(new URL('./prompts/autonomy.prompt.md', import.meta.url), 'utf8')
  const settings = spyOn(config, 'readSkyConfigFile').mockReturnValue(null)
  const reads = spyOn(prompts, 'readPromptFile').mockImplementation(async (file) =>
    file.endsWith('/autonomy.prompt.md') ? text : 'Answer the current question.',
  )
  const people = spyOn(entities, 'gatherPeopleEntities').mockResolvedValue([])
  const groups = spyOn(entities, 'gatherGroupEntities').mockResolvedValue([])
  const memories = spyOn(memory, 'loadMemories').mockResolvedValue([])
  const chat = async () => (await renderChatSystemPrompt({ config: {}, memoryDir: '', clock: {} })).prompt
  try {
    const owner = await chat()
    settings.mockReturnValue({ text: '{}', parsed: { headless: true } })
    const headless = await chat()
    settings.mockReturnValue({ text: '{}', parsed: { agent: { ...agent, role: ' ' } } })
    const incomplete = await chat()
    assert({
      given: 'personal, headless and incompletely configured notebooks',
      should: 'keep their original chat instructions without loading the agent prompt',
      actual: [
        owner.startsWith('Answer the current question.'),
        headless === owner,
        incomplete === owner,
        reads.mock.calls.length,
      ],
      expected: [true, true, true, 3],
    })

    settings.mockReturnValue({ text: '{}', parsed: { agent } })
    const first = await chat()
    text = 'Updated guidance.'
    const updated = await chat()
    const autonomyPrefix = first.slice(0, first.indexOf(owner))
    assert({
      given: 'an existing agent and a new version of its standing instructions',
      should: 'keep the task prompt, omit metadata and pick up the next version without provisioning again',
      actual: [
        first.includes('Never run as root'),
        first.includes('local copy of Sky'),
        /Linux|Ubuntu|macOS|created:/.test(autonomyPrefix),
        first.includes(owner),
        updated.startsWith('Updated guidance.\n\n' + owner),
        updated.includes('delegate_to_terminal_agent'),
      ],
      expected: [true, true, false, true, true, true],
    })
  } finally {
    memories.mockRestore()
    groups.mockRestore()
    people.mockRestore()
    reads.mockRestore()
    settings.mockRestore()
  }
})

test('Direct guest chat labels About Me as the agent profile, trims Native Mac tasks and describes guest VM tools', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'sky-agent-chat-prompt-'))
  const aboutMe = path.join(root, 'me', 'about.md')
  const settings = spyOn(config, 'readSkyConfigFile').mockReturnValue(null)
  const people = spyOn(entities, 'gatherPeopleEntities').mockResolvedValue([])
  const groups = spyOn(entities, 'gatherGroupEntities').mockResolvedValue([])
  const memories = spyOn(memory, 'loadMemories').mockResolvedValue([])
  try {
    await mkdir(path.dirname(aboutMe), { recursive: true })
    await writeFile(aboutMe, 'Atlas prepares weekly library digests.')
    const render = async () =>
      (await renderChatSystemPrompt({ config: { FILE_ABOUT_ME: aboutMe }, memoryDir: '', clock: {} })).prompt

    const personal = await render()
    settings.mockReturnValue({ text: '{}', parsed: { agent } })
    const guest = await render()

    assert({
      given: 'a personal installation and a guest using the same chat template',
      should: 'give the guest its own identity without changing the personal assistant',
      actual: [
        personal.includes('You are Sky,'),
        guest.includes('You are Sky,'),
        guest.includes('You are Atlas. Your role is Writer.'),
      ],
      expected: [true, false, true],
    })
    assert({
      given: 'a notebook with me/about.md rendered in personal mode versus agent mode',
      should:
        'label About Me as the agent profile in agent mode, strip Native Mac tasks, describe guest VM tools and keep personal chat unchanged',
      actual: [
        personal.includes('## About the person you are helping'),
        personal.includes('## Native Mac tasks'),
        personal.includes('## Guest VM tools'),
        guest.includes('## About the person you are helping'),
        guest.includes('## Your agent profile (About Me)'),
        guest.includes('Your responsibilities, success criteria and role-specific instructions follow.'),
        guest.includes('Atlas prepares weekly library digests.'),
        guest.includes('## Native Mac tasks'),
        guest.includes('delegate_to_terminal_agent'),
        guest.includes('agent_broker'),
        guest.includes('buy_item'),
        guest.includes('install_packages'),
        guest.includes('computer_task') && guest.includes('unavailable'),
      ],
      expected: [true, true, false, false, true, true, true, false, true, true, true, true, true],
    })
  } finally {
    memories.mockRestore()
    groups.mockRestore()
    people.mockRestore()
    settings.mockRestore()
    await rm(root, { recursive: true, force: true })
  }
})

test('Agent Chat, Heartbeat and assignments receive autonomy as system instructions', async () => {
  const responses = [
    { intent: 'reply', reply: 'Ready.', title: '', due: '', sources: [] },
    { summary: 'Nothing due.', task: null },
    { summary: 'Ready.', draft: 'A private draft.', question: '' },
  ]
  const model = new MockLanguageModelV4({
    doStream: [chatStep('Ready.')],
    doGenerate: responses.slice(1).map((value) => ({
      content: [{ type: 'text', text: JSON.stringify(value) }],
      finishReason: { unified: 'stop', raw: 'stop' },
      usage: {
        inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 },
        outputTokens: { total: 1, text: 1, reasoning: 0 },
      },
      warnings: [],
    })),
  })
  const settings = spyOn(config, 'readSkyConfigFile').mockReturnValue({ text: '{}', parsed: { agent } })
  const select = spyOn(models, 'aiModel').mockReturnValue({ model })
  try {
    const signal = AbortSignal.timeout(5000)
    const guidance = await withAgentAutonomy('')
    await replyToOwner({}, signal)
    await planInitiative({}, signal)
    await draftAssignment({}, signal)
    assert({
      given: 'three different agent tasks',
      should: 'include the same guidance once before each task while leaving the input alone',
      actual: [...model.doStreamCalls, ...model.doGenerateCalls].map(({ prompt }) => {
        const system = prompt.find((part) => part.role === 'system')?.content ?? ''
        return [
          system.startsWith(guidance),
          system.indexOf(guidance) === system.lastIndexOf(guidance),
          prompt
            .findLast((part) => part.role === 'user')
            ?.content.some((part) => part.type === 'text' && part.text.endsWith('{}')),
        ]
      }),
      expected: responses.map(() => [true, true, true]),
    })
  } finally {
    select.mockRestore()
    settings.mockRestore()
  }
})

test('Heartbeat corrects individual fields without echoing rejected text, extra keys or raw model errors', async () => {
  const response = (text: string, reason: 'stop' | 'length' = 'stop') => ({
    content: [{ type: 'text' as const, text }],
    finishReason: { unified: reason, raw: reason },
    usage: {
      inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 },
      outputTokens: { total: 1, text: 1, reasoning: 0 },
    },
    warnings: [],
  })
  const invalid = response(
    JSON.stringify({
      summary: 'private-value'.repeat(60),
      revisit: [{ sourceId: 'profile', on: 'private-value', at: '32:01' }],
      'private-key': 'private-value',
      task: null,
    }),
  )
  const valid = { summary: 'Nothing due.', task: null }
  const model = new MockLanguageModelV4({
    doGenerate: [
      invalid,
      response(JSON.stringify(valid)),
      response('private-value'),
      invalid,
      response('incomplete', 'length'),
      response('incomplete', 'length'),
    ],
  })
  const select = spyOn(models, 'aiModel').mockReturnValue({ model })
  try {
    const plan = () => planInitiative({}, AbortSignal.timeout(5000))
    const corrected = await plan()
    const rejected = await plan().then(
      () => '',
      (error: Error) => error.message,
    )
    const cut = await plan().then(
      () => '',
      (error: Error) => error.message,
    )
    const prompt = (index: number) =>
      model.doGenerateCalls[index].prompt.find((part) => part.role === 'system')?.content ?? ''
    const fields = (text: string) =>
      [
        'summary must have at most 600',
        'revisit[0].on',
        'YYYY-MM-DD',
        'revisit[0].at',
        'HH:MM',
        'only the requested fields',
      ].every((s) => text.includes(s))
    assert({
      given: 'a bad plan, an invalid response after correction and a truncated answer',
      should: 'correct once per check and report only safe, actionable hints on exhaustion',
      actual: {
        corrected,
        calls: model.doGenerateCalls.length,
        specific: [fields(prompt(1)), fields(rejected)],
        fallback: prompt(3).includes('valid JSON object'),
        truncated: [prompt(5), cut].every((s) => s.includes('cut off')),
        private: [prompt(1), prompt(3), rejected].some((s) => /private-(key|value)/.test(s)),
      },
      expected: { corrected: valid, calls: 6, specific: [true, true], fallback: true, truncated: true, private: false },
    })
  } finally {
    select.mockRestore()
  }
})

test('Agent AI tasks register in By Task, resolve runtime overrides, cache prompts and use a lightweight liveness probe', async () => {
  const ids = [
    'agent-turn',
    'agent-supervise',
    'agent-verify',
    'agent-feedback',
    'agent-request-review',
    'broker-auditor',
  ] as const
  const registered = ids.map((id) => MODEL_TASKS.find((t) => t.id === id)?.role)
  const aiConfig: SkyConfig['ai'] = {
    models: { strong: '', fast: '', transcription: '' },
    roles: { reasoning: 'default-opus-5.6', balanced: 'default-sonnet-5.6' },
    profiles: { atlas: { provider: 'ollama', model: 'sample-local' } },
    taskAssignments: {
      'agent-turn': { kind: 'preset', value: 'atlas' },
      'agent-feedback': { kind: 'preset', value: 'atlas' },
      'agent-request-review': { kind: 'preset', value: 'atlas' },
      'agent-verify': { kind: 'role', value: 'balanced' },
      'broker-auditor': { kind: 'preset', value: 'atlas' },
    },
  }
  const settings = spyOn(config, 'readSkyConfigFile').mockReturnValue({ text: '{}', parsed: { ai: aiConfig } })
  try {
    const modelId = (m: models.ResolvedModel['model']) => (typeof m === 'string' ? m : m.modelId)
    const heartbeatPinned = modelId(agentTaskModel('agent-turn').model)
    const feedbackPinned = modelId(agentTaskModel('agent-feedback').model)
    const reviewPinned = modelId(agentTaskModel('agent-request-review').model)
    const verifyBalanced = modelId(agentTaskModel('agent-verify').model)
    const auditorPinned = modelId(models.aiModelFor({ task: 'broker-auditor' }).model)
    const opusProbe = probeModel()
    aiConfig.roles!.reasoning = 'atlas'
    const localProbe = probeModel()
    aiConfig.roles!.reasoning = 'default-cerebras-qwen-3.8'
    const cerebrasProbe = probeModel()
    aiConfig.roles!.reasoning = 'default-opus-5.6'
    aiConfig.taskAssignments = {}
    const feedbackReset = modelId(agentTaskModel('agent-feedback').model)
    const reviewReset = modelId(agentTaskModel('agent-request-review').model)
    const heartbeatReset = modelId(agentTaskModel('agent-turn').model)
    const auditorReset = modelId(models.aiModelFor({ task: 'broker-auditor' }).model)

    const usage = {
      inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 },
      outputTokens: { total: 1, text: 1, reasoning: 0 },
    }
    const probeCallModel = new MockLanguageModelV4({
      doGenerate: {
        content: [{ type: 'text', text: 'OK' }],
        finishReason: { unified: 'stop', raw: 'stop' },
        usage,
        warnings: [],
      },
    })
    const cacheModel = new MockLanguageModelV4({
      provider: 'openai.responses',
      doStream: [chatStep({ name: 'list_linked_folders', input: {} }), chatStep('Done.')],
      doGenerate: [
        {
          content: [
            {
              type: 'text',
              text: JSON.stringify({
                satisfied: true,
                rationale: 'Verified.',
                artifactEvidence: ['Sample'],
                sourceEvidence: [],
                requiresExternalResult: false,
                missingInputs: [],
              }),
            },
          ],
          finishReason: { unified: 'stop', raw: 'stop' },
          usage,
          warnings: [],
        },
        {
          content: [
            {
              type: 'text',
              text: JSON.stringify({
                reviews: [
                  {
                    id: 'sample',
                    action: 'keep',
                    category: 'question',
                    reason: 'Unknown.',
                    quote: null,
                    source: null,
                    into: null,
                    question: null,
                  },
                ],
              }),
            },
          ],
          finishReason: { unified: 'stop', raw: 'stop' },
          usage,
          warnings: [],
        },
      ],
    })
    const select = spyOn(models, 'aiModel')
      .mockReturnValueOnce({ model: probeCallModel })
      .mockReturnValue({ model: cacheModel })
    const guest = spyOn(terminal, 'terminalGuest').mockReturnValue(true)
    const request = spyOn(broker, 'requestBroker').mockResolvedValue({ ok: true, message: '', folders: [] })
    try {
      const answered = await modelAnswers()
      await replyToOwner({ message: 'Check folders' }, AbortSignal.timeout(5000))
      await assessAssignment({ artifact: 'Sample' }, AbortSignal.timeout(5000))
      const review = await reviewRequests(
        { requests: [{ id: 'sample', question: 'Which address?' }] },
        AbortSignal.timeout(5000),
      )
      assert({
        given: 'the configured agent request task',
        should: 'parse structured feedback without giving the reviewer any tools',
        actual: [review.reviews[0].category, cacheModel.doGenerateCalls[1].tools?.length ?? 0],
        expected: ['question', 0],
      })
      assert({
        given: 'verification and outstanding question review',
        should: 'leave the output allowance to the selected model',
        actual: select.mock.calls.slice(-2).map(([, options]) => options?.maxOutputTokens),
        expected: [undefined, undefined],
      })
      const step0 = cacheModel.doStreamCalls[0]!.prompt
      const step1 = cacheModel.doStreamCalls[1]!.prompt
      const verifyCall = cacheModel.doGenerateCalls[0]!.prompt
      const step0Sys = step0.find((m) => m.role === 'system')
      const step1Last = step1.at(-1)
      const verifySys = verifyCall.find((m) => m.role === 'system')
      assert({
        given: 'registered agent tasks, lightweight outage probe, and cached reply/verify calls',
        should:
          'resolve task pins/roles/resets, cap probe tokens and effort safely, and attach Anthropic/OpenAI prompt cache breakpoints',
        actual: [
          registered,
          feedbackPinned,
          feedbackReset,
          reviewPinned,
          reviewReset,
          heartbeatPinned,
          verifyBalanced,
          auditorPinned,
          heartbeatReset,
          auditorReset,
          opusProbe.maxOutputTokens,
          opusProbe.providerOptions?.anthropic?.effort,
          localProbe.maxOutputTokens,
          localProbe.providerOptions,
          cerebrasProbe.providerOptions?.openai?.reasoningEffort,
          answered,
          probeCallModel.doGenerateCalls[0]?.maxOutputTokens,
          Boolean(step0Sys?.providerOptions?.anthropic?.cacheControl),
          Boolean(step0Sys?.providerOptions?.openai?.promptCacheBreakpoint),
          Boolean(step1Last?.providerOptions?.anthropic?.cacheControl),
          Boolean(verifySys?.providerOptions?.anthropic?.cacheControl),
          Boolean(verifySys?.providerOptions?.openai?.promptCacheBreakpoint),
        ],
        expected: [
          ['reasoning', 'reasoning', 'reasoning', 'balanced', 'reasoning', 'reasoning'],
          'sample-local',
          'claude-sonnet-5-6',
          'sample-local',
          'claude-opus-5-6',
          'sample-local',
          'claude-sonnet-5-6',
          'sample-local',
          'claude-opus-5-6',
          'claude-opus-5-6',
          16,
          'low',
          16,
          undefined,
          'none',
          true,
          16,
          true,
          true,
          true,
          true,
          true,
        ],
      })
    } finally {
      request.mockRestore()
      guest.mockRestore()
      select.mockRestore()
    }
  } finally {
    settings.mockRestore()
  }
})

test('superviseAssignment resolves agent-supervise overrides and restores default when reset', async () => {
  const aiConfig: SkyConfig['ai'] = {
    models: { strong: '', fast: '', transcription: '' },
    roles: { reasoning: 'default-opus-5.6', balanced: 'default-sonnet-5.6' },
    profiles: { atlas: { provider: 'ollama', model: 'sample-local', options: { maxOutputTokens: 4096 } } },
    taskAssignments: {},
  }
  const settings = spyOn(config, 'readSkyConfigFile').mockReturnValue({ text: '{}', parsed: { ai: aiConfig } })
  const seenModels: string[] = []
  const budgets: (number | undefined)[] = []
  const runTurn = spyOn(ChatEngine.prototype, 'runTurn').mockImplementation(async function (this: ChatEngine) {
    const resolved = (this as unknown as { model: models.ResolvedModel }).model
    budgets.push(resolved.maxOutputTokens)
    seenModels.push(typeof resolved.model === 'string' ? resolved.model : resolved.model.modelId)
    return {
      text: 'Continue on the next turn.',
      sourceUrls: [],
      toolRecords: [],
      usage: { input: 0, cacheRead: 0, cacheWrite: 0, output: 0 },
      stopped: false,
      approvalRoundsExhausted: false,
      cutShort: 'steps' as const,
    }
  })
  const checks = {
    steps: 4,
    criteria: 'Verify the draft.',
    artifacts: [],
    references: [],
    hasReady: () => false,
    canReview: () => true,
    read: () => undefined,
    passage: async () => undefined,
    research: async () => [],
    assertFresh: async () => {},
    verify: async () => ({
      satisfied: true,
      rationale: 'Verified.',
      artifactEvidence: [],
      sourceEvidence: [],
      missingInputs: [],
      requiresExternalResult: false,
      outcome: 'accepted' as const,
      reasons: [],
      runId: 'r1',
      checkedAt: '2026-01-13 09:00',
      policyRevision: 'p1',
      sourceVersions: {},
    }),
  } as unknown as AssignmentChecks
  try {
    await superviseAssignment({}, AbortSignal.timeout(5000), checks, 'Supervise.')
    aiConfig.taskAssignments = { 'agent-supervise': { kind: 'preset', value: 'atlas' } }
    await superviseAssignment({}, AbortSignal.timeout(5000), checks, 'Supervise.')
    aiConfig.taskAssignments = { 'agent-supervise': { kind: 'role', value: 'balanced' } }
    await superviseAssignment({}, AbortSignal.timeout(5000), checks, 'Supervise.')
    aiConfig.taskAssignments = {}
    await superviseAssignment({}, AbortSignal.timeout(5000), checks, 'Supervise.')
    assert({
      given: 'assignment supervision with a pinned preset and a role change',
      should: 'respect an explicit preset budget without inventing a ceiling on other calls',
      actual: budgets,
      expected: [undefined, 4096, undefined, undefined],
    })
    assert({
      given: 'superviseAssignment across default, preset pin, role override, and reset for agent-supervise',
      should: 'switch ChatEngine to the configured task model and restore reasoning default on reset',
      actual: seenModels,
      expected: ['claude-opus-5-6', 'sample-local', 'claude-sonnet-5-6', 'claude-opus-5-6'],
    })
  } finally {
    runTurn.mockRestore()
    settings.mockRestore()
  }
})
