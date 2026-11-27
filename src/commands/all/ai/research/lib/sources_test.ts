import { CommandResult, type CommandService } from '#commands/mod.ts'
import { getSchema } from '#shared/models/DomainCollection/query/execute.ts'
import type MarkdownStore from '#shared/models/Markdown/Store/mod.ts'
import { assert, test } from '#test'
import { PlainDate } from '#universal/dates/nbdt/mod.ts'
import { queryRoots, RESEARCH_SOURCES, sourceMission } from './sources.ts'
import { createResearchTools } from './tools.ts'

test('queryRoots names the root fields a query reads', () => {
  assert({
    given: 'one root, two roots with a repeat, an alias, and introspection',
    should: 'list each root field once, in order, by its own name, without introspection',
    actual: [
      queryRoots('{ meetings { path markdown } }'),
      queryRoots('{ meetings { path } recent: meetings(where: { recent: "7d" }) { path } videos { path } }'),
      queryRoots('{ folks: people { name path } }'),
      queryRoots('{ __typename journals { path } }'),
    ],
    expected: [['meetings'], ['meetings', 'videos'], ['people'], ['journals']],
  })
  assert({
    given: 'roots reached through a named fragment, a nested fragment, and an inline fragment',
    should: 'follow every fragment on the root type, so wrapping a root cannot hide it',
    actual: [
      queryRoots('{ ...Mine } fragment Mine on Query { messages { path } }'),
      queryRoots('{ ...Outer } fragment Outer on Query { ...Inner } fragment Inner on Query { chats { path } }'),
      queryRoots('{ ... on Query { people { path } } }'),
      queryRoots('{ ...Loop } fragment Loop on Query { ...Loop days { path } }'),
    ],
    expected: [['messages'], ['chats'], ['people'], ['days']],
  })
  assert({
    given: 'text that does not parse as GraphQL',
    should: 'read nothing rather than throw',
    actual: queryRoots('{ meetings(where: { path }'),
    expected: [],
  })
})

test('the research parts split the schema root fields, each root in exactly one part', async () => {
  const schemaRoots = Object.keys((await getSchema()).getQueryType()!.getFields()).sort()
  const partRoots = RESEARCH_SOURCES.flatMap((source) => source.roots)
  const ids = RESEARCH_SOURCES.map((source) => source.id)
  assert({
    given: "the notebook schema's root fields and the research parts",
    should: 'cover every root once, so a new root is assigned to a part before research can miss it',
    actual: { roots: [...partRoots].sort(), repeated: partRoots.length - new Set(partRoots).size, ids },
    expected: { roots: schemaRoots, repeated: 0, ids: ['people', 'meetings', 'messages', 'journal', 'records'] },
  })
})

test('an agent is told its part of the notebook after the question', () => {
  const [people, meetings] = RESEARCH_SOURCES
  const question = 'Who is Jane Doe?'
  const mission = sourceMission(meetings!, question, 'Preparing for the Atlas review')
  assert({
    given: 'the meetings part, a question and a purpose',
    should: 'ask the question as one agent was asked it, then name the part, its roots, and who reads person files',
    actual: mission,
    expected: [
      'Research question: Who is Jane Doe?',
      "Caller's purpose: Preparing for the Atlas review",
      [
        `Your part of the notebook: meetings, videos and recaps. ${meetings!.focus}`,
        'Query only these root fields: meetings, videos, recaps. Other agents search the other parts at the same time, so a query on any other root is rejected.',
        'Person files are read by the people part: use person_lookup only for a name the Active People list does not resolve.',
      ].join('\n'),
    ].join('\n\n'),
  })
  assert({
    given: 'the people part and no purpose',
    should: 'leave person files to it, and say nothing about a purpose',
    actual: {
      purpose: sourceMission(people!, question).includes("Caller's purpose"),
      personFiles: sourceMission(people!, question).includes('Person files are read by the people part'),
      start: sourceMission(people!, question).startsWith(
        `Research question: ${question}\n\nYour part of the notebook:`,
      ),
    },
    expected: { purpose: false, personFiles: false, start: true },
  })
})

const NULL_STORE = {
  resolveAll: () => [],
  resolve: () => ({ type: 'unresolved', value: null, raw: '' }),
} as unknown as MarkdownStore

function scopedTools(roots?: readonly string[]) {
  const executed: string[] = []
  const tools = createResearchTools({
    tasks: {
      run: async (_command: string, args: { graphql: string }) => {
        executed.push(args.graphql)
        return CommandResult.success({ paths: [] })
      },
    } as unknown as CommandService,
    baseDir: '/mock-notebook',
    today: new PlainDate('2026-01-27'),
    trace: { sources: new Set() },
    contextTokens: 1000,
    loadStore: async () => NULL_STORE,
    ...(roots ? { roots } : {}),
  })
  return { tools, executed }
}

test('a research agent runs only its own part of a query: a stray root is left out and named, a query wholly outside is refused', async () => {
  const { tools, executed } = scopedTools(['meetings', 'videos', 'recaps'])
  const [other, aliased, mixed, inline, own] = await Promise.all([
    tools.notebook_query.execute({ graphql: '{ people { path markdown } }' }),
    tools.notebook_query.execute({ graphql: '{ folks: people { path markdown } orgs { path markdown } }' }),
    tools.notebook_query.execute({ graphql: '{ meetings { path markdown } messages { path markdown } }' }),
    tools.notebook_query.execute({ graphql: '{ ... on Query { journals { path markdown } } }' }),
    tools.notebook_query.execute({ graphql: '{ meetings { path markdown } videos { path markdown } }' }),
  ])
  assert({
    given:
      'queries on other roots only (plain, aliased, in an inline fragment), one beside an own root, and one in-part query',
    should:
      'refuse those wholly outside as validation errors, run the mixed one without its stray root and say so, and run the in-part one',
    actual: {
      refused: [other, aliased, inline],
      mixed: (mixed as { scope?: string }).scope,
      ran: executed.length,
      ranMixedWithout: executed.some((query) => query.includes('meetings') && !query.includes('messages')),
      own: 'matched' in own,
    },
    expected: {
      refused: [
        {
          valid: false,
          errors: [
            'people is outside your part of the notebook. Query only these root fields: meetings, videos, recaps.',
          ],
        },
        {
          valid: false,
          errors: [
            'people, orgs are outside your part of the notebook. Query only these root fields: meetings, videos, recaps.',
          ],
        },
        {
          valid: false,
          errors: [
            'journals is outside your part of the notebook. Query only these root fields: meetings, videos, recaps.',
          ],
        },
      ],
      mixed: 'Left out messages: another part of the research searches it. Your root fields: meetings, videos, recaps.',
      ran: 2,
      ranMixedWithout: true,
      own: true,
    },
  })
})

test('research tools without a part query every root, and every part shares one tool definition', async () => {
  const { tools, executed } = scopedTools()
  await tools.notebook_query.execute({ graphql: '{ people { path markdown } }' })
  // Byte-identical definitions keep the agents' prompts one cache entry; only the roots behind them differ.
  const definitions = (roots?: readonly string[]) =>
    JSON.stringify(
      Object.entries(scopedTools(roots).tools).map(([name, tool]) => [name, tool.description, tool.inputSchema]),
    )
  assert({
    given: 'a tool set with no part, and the tool sets of two different parts',
    should: 'run any root, and describe the same tools in the same bytes for every part',
    actual: { ran: executed.length, same: definitions(['people']) === definitions(['meetings']) },
    expected: { ran: 1, same: true },
  })
})
