import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import * as path from 'node:path'
import type { LanguageModelV3StreamPart } from '@ai-sdk/provider'
import { isStepCount, streamText } from 'ai'
import { MockLanguageModelV3 } from 'ai/test'
import sharp from 'sharp'
import { GoogleClient } from '#lib/google/client.ts'
import { EMU_PER_PT } from '#lib/google/design.ts'
import { compileDeck } from '#lib/google/slidesCompose.ts'
import { TestSecretsProvider } from '#lib/secrets/TestSecretsProvider.ts'
import { PromptCatalog } from '#shared/prompts/catalog.ts'
import { assert, test } from '#test'
import type { MissionFormat } from './missionWorkspace.ts'
import { createMissionWorkspace, missionWorkspaces } from './missionWorkspace.ts'
import { createAgentTools, createMissionState } from './tools.ts'

const PROMPT_FILES = { doc: 'docs', slides: 'slides', sheet: 'sheets', script: 'script' }
const catalog = new PromptCatalog({
  sourceDir: path.resolve(import.meta.dirname, '../prompts'),
  overrideDir: path.resolve(import.meta.dirname, 'unused-test-overrides'),
})
const prompt = (name: string) => catalog.expand(`${name}.prompt.md`)

async function workspace(
  initial: MissionFormat[],
  loadPrompt = (kind: MissionFormat) => prompt(PROMPT_FILES[kind]),
  readOnly = false,
  exampleDir?: string,
) {
  const client = new GoogleClient({
    secrets: new TestSecretsProvider(),
    email: 'jane@example.com',
    client: { clientId: 'mock-id', clientSecret: 'mock-secret' },
    fetchFn: (async (_input: RequestInfo | URL): Promise<Response> => {
      throw new Error('Workspace selection must not call Google')
    }) as typeof fetch,
  })
  const tools = createAgentTools({
    client,
    slideExampleRoots: exampleDir ? { DIR_AI: exampleDir, DIR_FILES: exampleDir } : undefined,
    log: () => {},
    state: createMissionState(),
    missionModel: { model: 'test:workspace' },
    critiquePrompt: '',
    creativePrompt: '',
    deckCritiquePrompt: '',
    docCritiquePrompt: '',
  })
  return createMissionWorkspace({
    tools,
    initial,
    commonPrompt: await prompt('agent'),
    loadPrompt,
    log: () => {},
    readOnly,
  })
}

function model(partsByStep: LanguageModelV3StreamPart[][] = []) {
  let step = 0
  return new MockLanguageModelV3({
    doStream: async () => {
      const parts = partsByStep[step++] ?? [
        { type: 'text-start', id: 'report' },
        { type: 'text-delta', id: 'report', delta: 'Done.' },
        { type: 'text-end', id: 'report' },
      ]
      return {
        stream: new ReadableStream<LanguageModelV3StreamPart>({
          start(controller) {
            for (const part of parts) controller.enqueue(part)
            controller.enqueue({
              type: 'finish',
              finishReason: {
                unified: parts.some((part) => part.type === 'tool-call') ? 'tool-calls' : 'stop',
                raw: undefined,
              },
              usage: {
                inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 },
                outputTokens: { total: 1, text: 1, reasoning: 0 },
              },
            })
            controller.close()
          },
        }),
      }
    },
  })
}

test('the opening request and real target select the initial workspaces', () => {
  assert({
    given: 'single-format, mixed-format, targeted, and ambiguous missions with format names in their source content',
    should: 'select requested formats without loading unrelated formats from the brief or guessing every workspace',
    actual: [
      missionWorkspaces('Create a presentation for Atlas. Content: docs and spreadsheets are part of its roadmap.'),
      missionWorkspaces('Create a presentation about documents and spreadsheets'),
      missionWorkspaces('Create a presentation titled Spreadsheet Migration'),
      missionWorkspaces('Create a presentation without a spreadsheet'),
      missionWorkspaces(
        'Create a Google Doc titled Atlas Plan.\nSlides and sheets are mentioned in the supplied prose.',
      ),
      missionWorkspaces('Create a spreadsheet tracker for Atlas'),
      missionWorkspaces('Create a presentation and spreadsheet from this document'),
      missionWorkspaces('Fix the totals', 'sheet'),
      missionWorkspaces('Create a presentation from this file', 'doc'),
      missionWorkspaces('Turn this document into a presentation', 'doc'),
      missionWorkspaces('Help organize Atlas'),
    ],
    expected: [
      ['slides'],
      ['slides'],
      ['slides'],
      ['slides'],
      ['doc'],
      ['sheet'],
      ['slides', 'sheet'],
      ['sheet'],
      ['slides'],
      ['slides'],
      [],
    ],
  })
})

for (const kind of ['doc', 'slides', 'sheet', 'script'] as const) {
  test(`${kind} missions send only their workspace tools and instructions to the model`, async () => {
    const selected = await workspace([kind])
    const fake = model()
    const stream = streamText({
      model: fake,
      instructions: selected.instructions(),
      messages: [{ role: 'user', content: 'Complete the Atlas mission.' }],
      tools: selected.tools,
      activeTools: selected.activeTools(),
      prepareStep: selected.prepareStep,
    })
    await stream.text
    const sent = fake.doStreamCalls[0]!
    const names = new Set(sent.tools?.map((tool) => tool.name))
    const instructions = sent.prompt
      .filter((message) => message.role === 'system')
      .map((message) => message.content)
      .join('\n')
    assert({
      given: `a ${kind}-only mission at the actual streaming model boundary`,
      should: 'omit other formats from tool definitions and prompt content while keeping shared Drive capabilities',
      actual: {
        doc: names.has('create_doc'),
        suggestions: names.has('suggest_doc_edit'),
        slides: names.has('create_presentation'),
        sheet: names.has('create_spreadsheet'),
        inspect: names.has('inspect_cells'),
        script: ['get_script_outline', 'read_script', 'list_deployments', 'inspect_script_dependencies'].every((name) =>
          names.has(name),
        ),
        scriptInstructions: instructions.includes('# Google Apps Script'),
        shared: names.has('find_files') && names.has('read_file') && names.has('load_workspace_tools'),
        docInstructions: instructions.includes('## Styling Docs with batch_update_doc'),
        slideInstructions: instructions.includes('## Building Slides'),
        sheetInstructions: instructions.includes('## Building Spreadsheets'),
        audit:
          instructions.includes('inspect_cells') && instructions.includes('Independently recompute material totals'),
        slideTokens: instructions.includes('# Slide design defaults'),
        slideDesign:
          instructions.includes('## Presentation design') && instructions.includes('Never copy their colors'),
        exampleTool: names.has('view_slide_examples'),
      },
      expected: {
        doc: kind === 'doc',
        suggestions: kind === 'doc',
        slides: kind === 'slides',
        sheet: kind === 'sheet',
        inspect: kind === 'sheet',
        script: kind === 'script',
        scriptInstructions: kind === 'script',
        shared: true,
        docInstructions: kind === 'doc',
        slideInstructions: kind === 'slides',
        sheetInstructions: kind === 'sheet',
        audit: kind === 'sheet',
        slideTokens: kind === 'slides',
        slideDesign: kind === 'slides',
        exampleTool: false,
      },
    })
  })
}

test('the slide design example compiles to editable, proportional bars', async () => {
  const instructions = await prompt('slides')
  const example = JSON.parse(instructions.split('```json')[1]!.split('```')[0]!)
  const deck = compileDeck(example, [])
  const bars = deck.slides[0]?.requests.flatMap((request) => {
    const shape = request.createShape as
      | { shapeType: string; elementProperties: { size: { width: { magnitude: number } } } }
      | undefined
    return shape?.shapeType === 'RECTANGLE' ? [shape.elementProperties.size.width.magnitude] : []
  })
  assert({
    given: 'the worked comparison in the expanded design instructions',
    should: 'build the two bars with the same scale as the stated values and no image dependency',
    actual: [deck.deckProblems, deck.problems, deck.slides.length, bars],
    expected: [[], [], 1, [400 * EMU_PER_PT, 300 * EMU_PER_PT]],
  })
})

test('a mission can study a curated example only after loading Slides', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'sky-slide-gallery-'))
  try {
    await mkdir(path.join(dir, 'library'))
    await writeFile(path.join(dir, 'slide-examples.json'), JSON.stringify({ 'value-gap': 'library/atlas-private.png' }))
    await sharp({ create: { width: 8, height: 4, channels: 3, background: '#123456' } })
      .png()
      .toFile(path.join(dir, 'library/atlas-private.png'))
    const selected = await workspace(['doc'], undefined, true, dir)
    const refused = await selected.tools.view_slide_examples.execute({ ids: ['value-gap'] })
    const fake = model([
      [{ type: 'tool-call', toolCallId: 'load', toolName: 'load_workspace_tools', input: '{"formats":["slides"]}' }],
      [{ type: 'tool-call', toolCallId: 'look', toolName: 'view_slide_examples', input: '{"ids":["value-gap"]}' }],
    ])
    const stream = streamText({
      model: fake,
      instructions: selected.instructions(),
      messages: [{ role: 'user', content: 'Review how the Atlas deck could show the gap.' }],
      tools: selected.tools,
      activeTools: selected.activeTools(),
      prepareStep: selected.prepareStep,
      stopWhen: isStepCount(4),
    })
    await stream.text
    const calls = fake.doStreamCalls
    const result = calls[2]?.prompt
      .flatMap((message) => (message.role === 'tool' ? message.content : []))
      .find((part) => part.type === 'tool-result' && part.toolCallId === 'look')
    const output = result?.type === 'tool-result' ? result.output : undefined
    assert({
      given: 'a read-only mission selects a visual example from its newly enabled Slides workspace',
      should: 'send only the chosen image to the model, without an asset path, upload or Google write',
      actual: {
        refused: String(refused).includes('call load_workspace_tools'),
        available: calls.map((call) => call.tools?.some((tool) => tool.name === 'view_slide_examples')),
        index: calls.map((call) => call.prompt.some((m) => m.role === 'system' && m.content.includes('value-gap'))),
        uploads: calls.some((call) => call.tools?.some((tool) => tool.name === 'upload_image')),
        privatePath: JSON.stringify(calls).includes('atlas-private.png'),
        image:
          output?.type === 'content' &&
          output.value.some(
            (part) => part.type === 'file-data' && part.mediaType === 'image/png' && part.data.startsWith('iVBOR'),
          ),
      },
      expected: {
        refused: true,
        available: [false, true, true],
        index: [false, true, true],
        uploads: false,
        privatePath: false,
        image: true,
      },
    })
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('loading another workspace adds its tools and prompt on the next model step', async () => {
  const reads: MissionFormat[] = []
  const selected = await workspace(['slides'], async (kind) => {
    reads.push(kind)
    return prompt(PROMPT_FILES[kind])
  })
  const fake = model([
    [{ type: 'tool-call', toolCallId: 'load-sheet', toolName: 'load_workspace_tools', input: '{"formats":["sheet"]}' }],
  ])
  const stream = streamText({
    model: fake,
    instructions: selected.instructions(),
    messages: [{ role: 'user', content: 'Create a native chart in the Atlas presentation.' }],
    tools: selected.tools,
    activeTools: selected.activeTools(),
    prepareStep: selected.prepareStep,
    stopWhen: isStepCount(3),
  })
  await stream.text
  const calls = fake.doStreamCalls
  const names = calls.map((call) => new Set(call.tools?.map((tool) => tool.name)))
  const instructions = calls.map((call) =>
    call.prompt.filter((message) => message.role === 'system').map((message) => message.content),
  )
  const again = await selected.tools.load_workspace_tools.execute({ formats: ['sheet'] })
  assert({
    given: 'a Slides mission discovers it needs a sheet-backed chart',
    should: 'add Sheets once on the next step, retain the previous prompt prefix and history, and keep Docs unloaded',
    actual: {
      calls: calls.length,
      reads,
      sheets: names.map((tools) => tools.has('set_values')),
      docs: names.map((tools) => tools.has('create_doc')),
      samePrefix: instructions[1]?.[0] === instructions[0]?.[0] && instructions[1]?.[1] === instructions[0]?.[1],
      history: calls[1]?.prompt.some((message) => message.role === 'tool'),
      again,
    },
    expected: {
      calls: 2,
      reads: ['slides', 'sheet'],
      sheets: [false, true],
      docs: [false, false],
      samePrefix: true,
      history: true,
      again: { enabled: ['slides', 'sheet'], added: [] },
    },
  })
})

test('ambiguous missions begin with shared tools and can choose a workspace', async () => {
  const reads: MissionFormat[] = []
  const selected = await workspace([], async (kind) => {
    reads.push(kind)
    return 'Customized Atlas workspace instructions.'
  })
  const before = selected.activeTools()
  await selected.tools.load_workspace_tools.execute({ formats: ['doc'] })
  assert({
    given: 'a request whose format cannot be inferred locally',
    should: 'let the mission choose through one small loader without preloading every prompt or tool',
    actual: [
      before.includes('create_doc'),
      before.includes('create_presentation'),
      before.includes('create_spreadsheet'),
      reads,
      selected.activeTools().includes('create_doc'),
      selected.instructions().some((message) => message.content === 'Customized Atlas workspace instructions.'),
    ],
    expected: [false, false, false, ['doc'], true, true],
  })
})

test('a model cannot execute an unloaded workspace tool by guessing its name', async () => {
  const selected = await workspace(['slides'])
  const result = await selected.tools.create_doc.execute({ title: 'Atlas Plan', markdown: '# Atlas' })
  assert({
    given: 'a Slides-only mission calls a Docs tool that was absent from its payload',
    should: 'require an explicit workspace load before any Google request or mutation',
    actual: [String(result).includes('call load_workspace_tools'), selected.activeTools().includes('create_doc')],
    expected: [true, false],
  })
})

test('a read-only mission is offered only the tools that read', async () => {
  const selected = await workspace(['sheet'], undefined, true)
  await selected.tools.load_workspace_tools.execute({ formats: ['doc'] })
  const active: string[] = selected.activeTools()
  const refused = await selected.tools.set_values.execute({ spreadsheetId: 'sheet-1', range: 'Data!A1', csv: 'a,b' })
  const changing = [
    'set_values',
    'batch_update_spreadsheet',
    'create_doc',
    'batch_update_doc',
    'add_comment',
    'reply_to_comment',
    'share_file',
    'rename_file',
    'copy_file',
    'upload_image',
  ]
  assert({
    given: 'a read-only mission on a sheet that also loads Docs',
    should:
      'offer the reading tools of both formats and none that change a file, refuse a changing tool named anyway before any Google request, and say so in its instructions',
    actual: {
      reads: [
        'read_file',
        'list_comments',
        'get_values',
        'inspect_cells',
        'get_spreadsheet_outline',
        'get_doc_outline',
      ].every((name) => active.includes(name)),
      changes: active.filter((name) => changing.includes(name)),
      refused: String(refused).includes('this mission only reads'),
      told: selected.instructions().some((message) => String(message.content).includes('# This mission only reads')),
    },
    expected: { reads: true, changes: [], refused: true, told: true },
  })
})

test('Apps Script targets keep source and Sheets comparisons read-only', async () => {
  const selected = await workspace(missionWorkspaces('Trace the spreadsheet totals', 'script'))
  const active = selected.activeTools()
  const writable = await workspace(['sheet'])
  const refused = await writable.tools.load_workspace_tools.execute({ formats: ['script'] })
  assert({
    given: 'a script target referencing Sheets and a separate editable Sheet mission',
    should: 'offer comparison reads without edits, and keep source out of a writable session',
    actual: [
      missionWorkspaces('Inspect this Apps Script'),
      active.includes('get_script_outline'),
      active.includes('inspect_cells'),
      active.includes('set_values'),
      active.includes('share_file'),
      String(refused).includes('read-only'),
    ],
    expected: [['script'], true, true, false, false, true],
  })
})

test('mixed-format missions keep prompt caching within provider limits', async () => {
  const selected = await workspace(['doc', 'slides', 'sheet'])
  const prepared = selected.prepareStep({ messages: [{ role: 'user', content: 'Complete the Atlas mission.' }] })
  const cacheBreakpoints = [...prepared.instructions, ...prepared.messages].filter(
    (message) => message.providerOptions?.['anthropic']?.['cacheControl'],
  ).length
  assert({
    given: 'a mission requiring every Workspace format on a provider with four cache breakpoints',
    should: 'keep all requested tools and the history breakpoint without exceeding the cache limit',
    actual: [
      prepared.activeTools.includes('create_doc'),
      prepared.activeTools.includes('create_presentation'),
      prepared.activeTools.includes('create_spreadsheet'),
      cacheBreakpoints <= 4,
      !!prepared.messages.at(-1)?.providerOptions?.['anthropic']?.['cacheControl'],
    ],
    expected: [true, true, true, true, true],
  })
})

test('a failed prompt load leaves all newly requested workspaces disabled', async () => {
  const selected = await workspace(['slides'], async (kind) => {
    if (kind === 'sheet') throw new Error('Synthetic prompt read failed')
    return prompt(PROMPT_FILES[kind])
  })
  const before = selected.activeTools()
  const result = await selected.tools.load_workspace_tools.execute({ formats: ['doc', 'sheet'] })
  assert({
    given: 'one prompt in a mixed-format load fails',
    should: 'explain the failure and preserve the previously enabled Slides tools without partially enabling Docs',
    actual: [String(result).includes('No new formats were enabled'), selected.activeTools()],
    expected: [true, before],
  })
})
