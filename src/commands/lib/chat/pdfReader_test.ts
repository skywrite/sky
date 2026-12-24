import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import * as path from 'node:path'
import { type Tool, toolModelMessageSchema } from 'ai'
import { MockLanguageModelV4 } from 'ai/test'
import sharp from 'sharp'
import { assert, test } from '#test'
import { samplePdf } from '#test/pdf.ts'
import { PlainDate } from '#universal/dates/nbdt/mod.ts'
import { createFileTools, type ReadFileOutput } from './fileTools.ts'
import { PdfReader } from './pdfReader.ts'

const usage = {
  inputTokens: { total: 20, noCache: 20, cacheRead: 0, cacheWrite: 0 },
  outputTokens: { total: 20, text: 20, reasoning: 0 },
}
const noModel = () => {
  throw new Error('Unexpected model call')
}
const failure = (err: Error) => err.message

test('PDF search reaches late pages and exact text resumes even inside a page', async () => {
  const reader = new PdfReader(noModel)
  const dense = Array.from({ length: 98 }, (_, i) => `Atlas ${i} ${'alpha beta '.repeat(9)}end`).join('\n')
  const data = samplePdf([
    dense,
    ...Array.from({ length: 40 }, (_, i) => `Appendix ${i + 1}`),
    'Blue\norchid   total: 671',
  ])
  const first = await reader.read(data, {})
  const second = await reader.read(data, { cursor: first.nextCursor })
  const match = await reader.read(data, { search: 'BLUE orchid' })
  const many = await reader.read(data, { search: 'Appendix' })
  const rest = await reader.read(data, { search: 'Appendix', cursor: many.nextCursor })
  const exact = await reader.read(data, { page: 42 })
  const changed = await reader.read(samplePdf(['Different version']), { cursor: first.nextCursor }).catch(failure)
  const stale = await reader.read(data, { search: 'Other', cursor: many.nextCursor }).catch(failure)
  const wrongPage = await reader.read(data, { page: 43 }).catch(failure)
  assert({
    given: 'text beyond the first window, a phrase across lines and a changed version',
    should: 'read the entire dense page without loss, locate the last page and refuse stale or invalid positions',
    actual: [
      !!first.nextCursor,
      first.excerpts![0]!.text.length <= 8000,
      first.excerpts![0]!.text + second.excerpts![0]!.text === dense,
      match.totalPages,
      match.excerpts,
      exact.excerpts,
      many.excerpts!.length + rest.excerpts!.length,
      rest.from === many.through + 1,
      String(changed).includes('changed'),
      String(stale).includes('changed'),
      String(wrongPage).includes('42 pages'),
    ],
    expected: [
      true,
      true,
      true,
      42,
      [{ page: 42, text: 'Blue orchid total: 671' }],
      [{ page: 42, text: 'Blue\norchid total: 671' }],
      40,
      true,
      true,
      true,
      true,
    ],
  })
})

test('an unavailable PDF interpreter falls back to bounded text with no skipped pages or characters', async () => {
  const reader = new PdfReader(noModel)
  const dense = Array.from({ length: 99 }, (_, i) => `Row ${i} ${'a'.repeat(90)}`).join('\n')
  const pages = ['Introduction', dense, 'Last paragraph']
  const data = samplePdf(pages)
  const question = 'Which rows changed?'
  const first = await reader.read(data, { question })
  const second = await reader.read(data, { question, cursor: first.nextCursor })
  const third = await reader.read(data, { question, cursor: second.nextCursor })
  const results = [first, second, third]
  assert({
    given: 'a failed question covering a short page, a long one and a final paragraph',
    should: 'mark the failure and let the caller resume across both kinds of boundary',
    actual: [
      results.every((result) => result.warnings.join(' ').includes('interpretation failed')),
      results.map((result) => [result.from, result.through]),
      third.nextCursor,
      results.flatMap((result) => result.excerpts!.map((item) => item.text)).join('') === pages.join(''),
    ],
    expected: [
      true,
      [
        [1, 1],
        [2, 2],
        [2, 3],
      ],
      undefined,
      true,
    ],
  })
})

test('PDF page questions are isolated from the conversation and checked against the page', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'sky-pdf-reader-'))
  try {
    const bytes = samplePdf(['Unrelated opening page', 'Total amount: 750', 'Private appendix'])
    const file = path.join(root, 'Atlas.pdf')
    await writeFile(file, bytes)
    let current = 'reader-a'
    const calls: string[] = []
    const models: string[] = []
    const visuals: number[] = []
    const reader = new PdfReader((name) => ({
      model: new MockLanguageModelV4({
        modelId: name ?? current,
        doGenerate: async ({ prompt, tools }) => {
          calls.push(JSON.stringify([prompt, tools]))
          models.push(name ?? current)
          const user = prompt.find((p) => p.role === 'user')
          for (const part of user?.content ?? []) {
            if (part.type !== 'file' || part.data.type !== 'data') continue
            if (part.mediaType !== 'image/jpeg') throw new Error('Unexpected native document')
            const page = await sharp(
              typeof part.data.data === 'string' ? Buffer.from(part.data.data, 'base64') : part.data.data,
            ).metadata()
            visuals.push(page.height!)
          }
          return {
            content: [
              {
                type: 'text',
                text: JSON.stringify({
                  findings: [
                    { page: 2, detail: 'Total', quote: 'Total amount: 750' },
                    { page: 2, detail: 'Check original', quote: 'Unverified phrase' },
                    { page: 45, detail: 'Unsupported page', quote: null },
                  ],
                  uncertainties: [],
                }),
              },
            ],
            finishReason: { unified: 'stop', raw: 'stop' },
            usage,
            warnings: [],
          }
        },
      }),
    }))
    const tools = createFileTools({
      today: new PlainDate('2026-01-27'),
      cwd: root,
      attachmentsRoot: path.join(root, 'files'),
      pdfReader: reader,
      onAttachments: () => {},
    })
    const tool = tools.read_file as Tool
    const input = { path: file, page: 2, question: 'What is the total?' }
    const execution = {
      toolCallId: 'read',
      messages: [{ role: 'user' as const, content: 'Private conversation' }],
      context: {},
    }
    const run = async (model?: string) => (await tool.execute!({ ...input, model }, execution)) as ReadFileOutput
    const output = await run()
    if (!output.success || !output.pdf) throw new Error('Expected a reading')
    const result = await tool.toModelOutput!({ ...execution, input, output })
    const valid = toolModelMessageSchema.safeParse({
      role: 'tool',
      content: [{ type: 'tool-result', toolName: 'read_file', toolCallId: 'read', output: result }],
    })
    const override = await run('frontier')
    await run('frontier')
    const preset = await run('atlas-reader')
    const back = await run()
    current = 'reader-b'
    await run()
    const response = JSON.stringify(result)
    assert({
      given: 'one page with a question, one-off overrides, cached repeats and a reader reassignment',
      should:
        'send only this page to the assigned reader, preserve citations and the original, and keep binary data out of chat',
      actual: [
        Object.keys(tools),
        models,
        [override, preset, back].map((result) => result.success && result.pdf?.model),
        visuals,
        calls.every(
          (call) =>
            call.includes('What is the total?') &&
            call.includes('Total amount') &&
            !/Unrelated opening|Private appendix|Private conversation|Atlas.pdf|application\/pdf/.test(call),
        ),
        result.type,
        valid.success,
        output.pdf.reading?.findings.map((f) => f.quote),
        output.pdf.reading?.uncertainties.length,
        response.includes('Unverified phrase'),
        response.includes('Unsupported page'),
        response.includes('image/jpeg'),
        response.length < 2000,
        (await readFile(output.attachmentPath!)).equals(bytes),
      ],
      expected: [
        ['read_file'],
        ['reader-a', 'frontier', 'atlas-reader', 'reader-b'],
        ['frontier', 'atlas-reader', 'reader-a'],
        [1800, 1800, 1800, 1800],
        true,
        'json',
        true,
        ['Total amount: 750', null],
        2,
        false,
        false,
        false,
        true,
        true,
      ],
    })
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('PDF originals send only one selected page to chat and never invoke the reader', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'sky-pdf-original-'))
  try {
    const bytes = samplePdf(['First page', null, 'Unrelated appendix'])
    const file = path.join(root, 'Atlas.pdf')
    await writeFile(file, bytes)
    let calls = 0
    const options = {
      today: new PlainDate('2026-01-27'),
      cwd: root,
      attachmentsRoot: path.join(root, 'files'),
      pdfReader: new PdfReader(() => {
        calls++
        return noModel()
      }),
      onAttachments: () => {},
    }
    const tool = createFileTools(options).read_file as Tool
    const execution = { toolCallId: 'visual', messages: [], context: {} }
    const input = { path: file, page: 2, originals: true }
    const output = (await tool.execute!(input, execution)) as ReadFileOutput
    if (!output.success) throw new Error(output.error)
    const result = await tool.toModelOutput!({ ...execution, input, output: { ...output, repeated: 'Repeat' } })
    const image = result.type === 'content' && result.value[1]
    if (!image || image.type !== 'file' || image.data.type !== 'data' || typeof image.data.data !== 'string')
      throw new Error('Missing rendered page')
    const decoded = sharp(Buffer.from(image.data.data, 'base64'))
    const info = await decoded.metadata()
    const stats = await decoded.stats()
    const lost = await tool.toModelOutput!({ ...execution, input, output: structuredClone(output) })
    const invalid = await Promise.all(
      [
        { page: undefined },
        { page: 0 },
        { page: 4 },
        { page: 1.5 },
        { question: 'Total?' },
        { model: 'frontier' },
        { search: 'total' },
        { cursor: 'next' },
      ].map(async (change) => (await tool.execute!({ ...input, ...change }, execution)) as ReadFileOutput),
    )
    const restricted = createFileTools({ ...options, allowedRoot: root }).read_file as Tool
    const browser = (await restricted.execute!(input, execution)) as ReadFileOutput
    assert({
      given:
        'a raster page between two text pages, a repeated result, missing pixels, invalid requests and a private browser',
      should: 'send a bounded JPEG only to chat, keep its archived source and reject ambiguous or restricted overrides',
      actual: [
        calls,
        output.pdf,
        JSON.stringify(output).length < 2000,
        result.type === 'content' && result.value.length,
        JSON.stringify(result).includes('PDF page 2 of 3'),
        JSON.stringify(result).includes(Buffer.from(bytes).toString('base64')),
        image.mediaType,
        info.format,
        info.height,
        stats.channels[0]!.mean < 100,
        image.data.data.length <= 1024 * 1024,
        image.providerOptions?.sky?.pdfPage,
        image.providerOptions?.sky?.attachmentPath === output.attachmentPath,
        toolModelMessageSchema.safeParse({
          role: 'tool',
          content: [{ type: 'tool-result', toolName: 'read_file', toolCallId: 'visual', output: result }],
        }).success,
        lost.type,
        invalid.every((v) => !v.success && v.error.includes('PDF')),
        browser.success,
      ],
      expected: [
        0,
        { totalPages: 3, from: 2, through: 2, originalPage: 2, warnings: [] },
        true,
        2,
        true,
        false,
        'image/jpeg',
        'jpeg',
        1800,
        true,
        true,
        2,
        true,
        true,
        'error-text',
        true,
        false,
      ],
    })
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('PDF model choices reject unknown presets and mismatched continuations', async () => {
  const data = samplePdf(Array.from({ length: 34 }, (_, i) => 'Section ' + i))
  const reader = new PdfReader(noModel)
  const question = 'Which sections are included?'
  const start = await reader.read(data, { question })
  const changed = await reader.read(data, { question, model: 'frontier', cursor: start.nextCursor }).catch(failure)
  const bad = await new PdfReader().read(data, { question, model: 'constructor' }).catch(failure)
  const search = await reader.read(data, { search: 'Section', model: 'frontier' }).catch(failure)
  assert({
    given: 'a model change halfway through a question, an inherited property as a preset and a local search',
    should: 'reject each before submitting any model request',
    actual: [
      !!start.nextCursor,
      String(changed).includes('changed'),
      String(bad).includes('Unknown PDF reader'),
      String(search).includes('locally'),
    ],
    expected: [true, true, true, true],
  })
})

test('scan readings stay bounded and failures preserve other pages without leaking bytes', async () => {
  const data = samplePdf([null, null, null, null, 'Last text'])
  let fail = true
  const counts: number[] = []
  const model = new MockLanguageModelV4({
    doGenerate: async ({ prompt }) => {
      const pages = prompt.find((p) => p.role === 'user')!.content.filter((p) => p.type === 'file')
      counts.push(pages.length)
      if (fail) throw new Error('Unavailable')
      return {
        content: [
          {
            type: 'text',
            text: JSON.stringify({ findings: [{ page: 1, detail: 'Image', quote: null }], uncertainties: [] }),
          },
        ],
        finishReason: { unified: 'stop', raw: 'stop' },
        usage,
        warnings: [],
      }
    },
  })
  const reader = new PdfReader(() => ({ model, maxRetries: 0 }))
  const search = await reader.read(data, { search: 'last text' })
  const failed = await reader.read(data, {}).catch(failure)
  const partial = await reader.read(samplePdf(['Other terms', null]), {})
  fail = false
  const retry = await reader.read(data, {})
  const next = await reader.read(data, { cursor: retry.nextCursor })
  const mixed = await reader.read(
    samplePdf([{ imageWithText: 'Figure caption and paragraphs.\n'.repeat(8) }, 'Appendix']),
    {
      question: 'What does the figure show?',
    },
  )
  const bad = await reader.read(new TextEncoder().encode('%PDF-invalid'), {}).catch(failure)
  const controller = new AbortController()
  const cancelled = reader.read(data, {}, controller.signal).catch(failure)
  controller.abort(new Error('Stopped'))
  assert({
    given: 'scans and text in one PDF, an unavailable model, an invalid file, then a cancelled read',
    should: 'label search gaps, keep readable text, retry failures, and send at most three page images at once',
    actual: [
      search.excerpts,
      search.warnings.join(' ').includes('1, 2, 3, 4'),
      String(failed).includes('PDF interpretation failed'),
      partial.excerpts,
      retry.visualPages,
      retry.reading?.uncertainties.length,
      mixed.visualPages,
      !!retry.nextCursor,
      next.from,
      next.through,
      next.nextCursor,
      counts,
      String(bad).includes('fresh PDF'),
      await cancelled,
    ],
    expected: [
      [{ page: 5, text: 'Last text' }],
      true,
      true,
      [{ page: 1, text: 'Other terms' }],
      [1, 2, 3],
      2,
      [1],
      true,
      4,
      5,
      undefined,
      [3, 1, 3, 1, 1],
      true,
      'Stopped',
    ],
  })
})
