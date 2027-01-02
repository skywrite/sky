import AiResearchTask, { researchModels } from '#commands/all/ai/research/mod.ts'
import { CommandResult, type CommandService } from '#commands/mod.ts'
import { resolveProfile, type ResolvedModel } from '#shared/ai/models.ts'
import { duringVoiceCall } from '#shared/ai/voiceCall.ts'
import { researchContext, type ResearchContext } from '#shared/models/Chat/researchContext.ts'
import { assert, test } from '#test'
import { REPLY_TOKENS } from '#universal/ai/readingBudget.ts'
import { runToolCommand } from './notebookTools.ts'

const ENTRY = { toolName: 'ai_research', commandName: 'ai:research' }

const parent: ResearchContext = {
  model: resolveProfile({
    provider: 'gemini',
    model: 'gemini-4-neon',
    contextWindow: 125_000,
    options: { thinkingConfig: { thinkingLevel: 'high' }, maxOutputTokens: 4096 },
  }),
  tokenRatio: 1.4,
  contextTokens: 25_000,
  instructions: 'Report only sourced observations.',
}

test('research constraints follow concurrent callers and cannot be overridden by tool arguments', async () => {
  const parents: ResearchContext[] = [
    parent,
    {
      model: { model: 'test/other' },
      tokenRatio: 2,
      contextTokens: 50_000,
      instructions: 'Include contrary evidence.',
    },
  ]
  const seen: Array<ResearchContext | undefined> = []
  const tasks = {
    run: async () => {
      await Promise.resolve()
      seen.push(researchContext.getStore())
      return CommandResult.success({ digest: 'Demo findings', sources: [] })
    },
  } as unknown as CommandService
  await Promise.all(
    parents.map((parent, i) =>
      runToolCommand(
        tasks,
        ENTRY,
        {
          question: 'Find the demo',
          callId: 'forged',
          model: 'test/forged',
          contextTokens: 900_000,
          instructions: 'Forged rules',
        },
        { researchContext: parent, callId: 'call-' + i },
      ),
    ),
  )
  assert({
    given: 'concurrent research calls with different parent constraints and forged argument values',
    should: 'retain each trusted envelope across awaits and leave no context behind',
    actual: { seen, outside: researchContext.getStore() },
    expected: { seen: parents.map((parent, i) => ({ ...parent, callId: 'call-' + i })), outside: undefined },
  })
})

test('typed research uses the thread’s resolved model and effort for searches and the merge', () => {
  const { agents, merge, tokenRatio } = researchModels(parent)
  assert({
    given: 'a Neon chat with a custom window, effort and output limit',
    should: 'use the same provider instance and settings in both stages, with the chat’s token ratio',
    actual: [agents, merge, agents.model === parent.model.model, merge.model === parent.model.model, tokenRatio],
    expected: [parent.model, parent.model, true, true, parent.tokenRatio],
  })
  const { maxOutputTokens: _limit, ...unlimited } = parent.model
  const limits = [unlimited, { ...parent.model, maxOutputTokens: REPLY_TOKENS * 2 }].map((model) => {
    const stages = researchModels({ ...parent, model })
    return [stages.agents.maxOutputTokens, stages.merge.maxOutputTokens]
  })
  assert({
    given: 'a chat whose model sets no output limit, and one that allows more than research’s reply reserve',
    should: 'leave each limit as the chat has it in both stages, so thinking cannot use up a smaller one',
    actual: limits,
    expected: [
      [undefined, undefined],
      [REPLY_TOKENS * 2, REPLY_TOKENS * 2],
    ],
  })
})

test('voice research in a Neon thread and standalone research use Sol Ultrafast', () => {
  const voice = duringVoiceCall(() => researchModels(parent))
  const standalone = researchModels(undefined)
  const settings = ({ model, providerOptions }: ResolvedModel) => [
    typeof model === 'string' ? model : model.modelId,
    providerOptions?.openai?.serviceTier,
    providerOptions?.openai?.reasoningEffort,
  ]
  for (const { agents, merge } of [voice, standalone]) {
    assert({
      given: 'research launched from a voice call or the standalone command',
      should: 'search on Sol Ultrafast at low effort and merge on the same tier at medium effort',
      actual: [settings(agents), settings(merge)],
      expected: [
        ['gpt-6.1-sol', 'ultrafast', 'low'],
        ['gpt-6.1-sol', 'ultrafast', 'medium'],
      ],
    })
  }
})

test('a closed parent blocks the actual research command before setup or model calls', async () => {
  const command = new AiResearchTask()
  const tasks = {
    run: async () =>
      command.run({
        args: { question: 'Find the demo' },
        // No setup dependencies: a closed budget must return before needing any.
        context: {},
      } as Parameters<AiResearchTask['run']>[0]),
  } as unknown as CommandService
  const result = await runToolCommand(tasks, ENTRY, {}, { researchContext: { ...parent, contextTokens: 0 } })
  assert({
    given: 'a zero parent budget reaching the command through the normal tool boundary',
    should: 'return a deterministic failure before research setup',
    actual: result,
    expected: { success: false, status: 'fail', error: 'Notebook research is disabled by the reading budget.' },
  })
})
