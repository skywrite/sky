import { spyOn } from 'bun:test'
import { readFile } from 'node:fs/promises'
import { MockLanguageModelV4 } from 'ai/test'
import * as entities from '#commands/all/ai/context/_entityContext.ts'
import { renderChatSystemPrompt } from '#commands/lib/chat/systemPrompt.ts'
import { draftAssignment, planInitiative, replyToOwner } from '#lib/workstreams/ai.ts'
import * as models from '#shared/ai/models.ts'
import * as config from '#shared/config/loader.ts'
import * as memory from '#shared/models/Memory/mod.ts'
import * as prompts from '#shared/prompts/load.ts'
import { assert, test } from '#test'
import { withAgentAutonomy } from './autonomyPrompt.ts'
import * as broker from './broker/client.ts'
import { readOnly } from './folders/protocol.ts'
import * as terminal from './terminal/mod.ts'

const agent = { name: 'Atlas', role: 'Writer' }

test('managed agent Chat can check folder access without reading a file or starting an assignment', async () => {
  const usage = {
    inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 },
    outputTokens: { total: 1, text: 1, reasoning: 0 },
  }
  const lookup = {
    content: [{ type: 'tool-call' as const, toolName: 'list_linked_folders', toolCallId: 'lookup', input: '{}' }],
    finishReason: { unified: 'tool-calls' as const, raw: 'tool_calls' },
    usage,
    warnings: [],
  }
  const reply = {
    content: [
      {
        type: 'text' as const,
        text: JSON.stringify({ intent: 'reply', reply: 'Checked.', title: '', due: '', sources: [] }),
      },
    ],
    finishReason: { unified: 'stop' as const, raw: 'stop' },
    usage,
    warnings: [],
  }
  const model = new MockLanguageModelV4({ doGenerate: [lookup, reply, lookup, reply, lookup, reply, reply] })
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
    JSON.stringify(model.doGenerateCalls[step]?.prompt.find((part) => part.role === 'tool'))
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
        model.doGenerateCalls[6]?.tools?.some((tool) => tool.name === 'list_linked_folders') ?? false,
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
    assert({
      given: 'an existing agent and a new version of its standing instructions',
      should: 'keep the task prompt, omit metadata and pick up the next version without provisioning again',
      actual: [
        first.includes('Never run as root'),
        first.includes('local copy of Sky'),
        /Linux|Ubuntu|macOS|created:/.test(first.slice(0, -owner.length)),
        first.endsWith(owner),
        await chat(),
      ],
      expected: [true, true, false, true, 'Updated guidance.\n\n' + owner],
    })
  } finally {
    memories.mockRestore()
    groups.mockRestore()
    people.mockRestore()
    reads.mockRestore()
    settings.mockRestore()
  }
})

test('Agent Chat, Heartbeat and assignments receive autonomy as system instructions', async () => {
  const responses = [
    { intent: 'reply', reply: 'Ready.', title: '', due: '', sources: [] },
    { summary: 'Nothing due.', task: null },
    { summary: 'Ready.', draft: 'A private draft.', question: '' },
  ]
  const model = new MockLanguageModelV4({
    doGenerate: responses.map((value) => ({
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
      actual: model.doGenerateCalls.map(({ prompt }) => {
        const system = prompt.find((part) => part.role === 'system')?.content ?? ''
        return [
          system.startsWith(guidance),
          system.indexOf(guidance) === system.lastIndexOf(guidance),
          prompt.find((part) => part.role === 'user')?.content,
        ]
      }),
      expected: responses.map(() => [true, true, [{ type: 'text' as const, text: '{}' }]]),
    })
  } finally {
    select.mockRestore()
    settings.mockRestore()
  }
})
