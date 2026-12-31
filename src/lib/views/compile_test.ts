import { readFile } from 'node:fs/promises'
import * as path from 'node:path'
import { assert, test } from '#test'
import { CHAT_VIEW_INSTRUCTIONS } from './chatTool.ts'
import { compileView, escapeInlineScript } from './compile.ts'
import { AssignmentView } from './schema.ts'

test({ name: 'compileView compiles valid React TSX using react and @sky/view' }, async () => {
  const code = `
    import { useState } from 'react'
    import { Stack, Text, SegmentedControl, useSkyView } from '@sky/view'

    export default function View({ data }: { data: { label: string } }) {
      const { setAnswer } = useSkyView()
      const [choice, setChoice] = useState('july')
      return (
        <Stack gap="sm">
          <Text>{data.label}</Text>
          <SegmentedControl
            value={choice}
            onChange={(value) => {
              setChoice(value)
              setAnswer({ label: 'Choose ' + value, text: 'Selected ' + value })
            }}
            data={[{ label: 'June', value: 'june' }, { label: 'July', value: 'july' }]}
          />
        </Stack>
      )
    }
  `
  const result = await compileView(code)
  assert({
    given: 'a valid interactive React view importing only react and @sky/view',
    should: 'compile cleanly to an IIFE referencing __SKY_VIEW_MODULES__ and __SKY_MOUNT_VIEW__',
    actual: {
      ok: result.ok,
      hasModules: result.ok && result.compiled.includes('__SKY_VIEW_MODULES__'),
      hasMount: result.ok && result.compiled.includes('__SKY_MOUNT_VIEW__'),
      hashLength: result.ok ? result.hash.length : 0,
    },
    expected: {
      ok: true,
      hasModules: true,
      hasMount: true,
      hashLength: 64,
    },
  })
})

test({ name: 'compileView rejects disallowed imports and unknown @sky/view exports' }, async () => {
  const nodeImport = await compileView(`
    import fs from 'node:fs'
    export default function View() { return <div>{String(fs)}</div> }
  `)
  const relativeImport = await compileView(`
    import { secret } from './other.ts'
    export default function View() { return <div>{String(secret)}</div> }
  `)
  const badExport = await compileView(`
    import { NonExistentWidget } from '@sky/view'
    export default function View() { return <NonExistentWidget /> }
  `)
  const missingDefault = await compileView(`
    export function NamedOnly() { return <div>hi</div> }
  `)

  assert({
    given: 'views attempting disallowed imports, unknown exports, or missing default export',
    should: 'fail compilation with actionable messages',
    actual: {
      nodeRejected: !nodeImport.ok && nodeImport.error.includes('Disallowed import "node:fs"'),
      relativeRejected: !relativeImport.ok && relativeImport.error.includes('Disallowed import "./other.ts"'),
      badExportRejected: !badExport.ok,
      missingDefaultRejected: !missingDefault.ok,
    },
    expected: {
      nodeRejected: true,
      relativeRejected: true,
      badExportRejected: true,
      missingDefaultRejected: true,
    },
  })
})

test({ name: 'AssignmentView schema validates JSON data and relative photo paths' }, () => {
  const valid = AssignmentView.safeParse({
    title: 'Balcony Comparison',
    code: 'export default function View() { return null }',
    data: JSON.stringify({ items: [{ name: 'Solstice Rail Table', price: '$189' }] }),
    photos: [{ id: 'p1', folder: 'Saved-Photos', path: 'balcony/table.jpg', alt: 'Balcony rail table' }],
  })
  const badJson = AssignmentView.safeParse({
    code: 'export default function View() { return null }',
    data: '{invalid',
  })
  const traversalPhoto = AssignmentView.safeParse({
    code: 'export default function View() { return null }',
    photos: [{ id: 'p1', folder: 'Saved-Photos', path: '../secret.jpg' }],
  })

  assert({
    given: 'valid and invalid AssignmentView payloads',
    should: 'accept bounded valid views and reject malformed JSON or path traversal photos',
    actual: [valid.success, badJson.success, traversalPhoto.success],
    expected: [true, false, false],
  })
})

test('View photo IDs and the preview budget span both photo sources', () => {
  const check = (ids: string[]) =>
    AssignmentView.safeParse({
      code: 'export default () => null',
      photos: [{ id: 'first', folder: 'workspace', path: 'atlas.png' }],
      workspacePhotos: ids.map((id) => ({ id, path: 'atlas.png' })),
    }).success
  assert({
    given: 'a real linked folder named workspace and private image references',
    should: 'keep the sources distinct and reject duplicate IDs and excess images',
    actual: [check(['second']), check(['first']), check(Array.from({ length: 24 }, (_, i) => String(i)))],
    expected: [true, false, false],
  })
})

test({ name: 'escapeInlineScript neutralizes closing script tags and HTML comment openers' }, () => {
  assert({
    given: 'compiled JS containing </script> and <!--',
    should: 'escape them without altering runtime string semantics',
    actual: escapeInlineScript('const s = "</script><!--";'),
    expected: 'const s = "<\\/script><\\!--";',
  })
})

test({ name: 'every TSX example in assignment.prompt.md compiles cleanly with compileView' }, async () => {
  const promptPath = path.join(import.meta.dir, '../workstreams/prompts/assignment.prompt.md')
  const prompt = await readFile(promptPath, 'utf8')
  const blocks = [...prompt.matchAll(/```tsx\n([\s\S]*?)```/g)].map((match) => match[1]!)
  const results = await Promise.all(blocks.map((code) => compileView(code)))

  assert({
    given: 'the TSX examples documented in assignment.prompt.md',
    should: 'include at least three examples and compile every single one without error',
    actual: {
      count: blocks.length,
      errors: results.flatMap((res, index) => (res.ok ? [] : [`Example ${index + 1}: ${res.error}`])),
    },
    expected: {
      count: 3,
      errors: [],
    },
  })
})

test({ name: 'every TSX example in CHAT_VIEW_INSTRUCTIONS compiles cleanly with compileView' }, async () => {
  const blocks = [...CHAT_VIEW_INSTRUCTIONS.matchAll(/```tsx\n([\s\S]*?)```/g)].map((match) => match[1]!)
  const results = await Promise.all(blocks.map((code) => compileView(code)))

  assert({
    given: 'the TSX examples documented in CHAT_VIEW_INSTRUCTIONS',
    should: 'include both chart and SlideDeck examples and compile cleanly without error',
    actual: {
      count: blocks.length,
      errors: results.flatMap((res, index) => (res.ok ? [] : [`Example ${index + 1}: ${res.error}`])),
    },
    expected: {
      count: 2,
      errors: [],
    },
  })
})

test(
  { name: 'AssignmentView and compileView accept large multi-slide decks without artificial size ceilings' },
  async () => {
    const slides = Array.from({ length: 50 }, (_, index) => {
      const paths = Array.from(
        { length: 40 },
        (_, line) =>
          `<path d="M ${line * 20} 10 L ${line * 20 + 180} 260" stroke="#4F6BED" strokeWidth="2" opacity="0.65" />`,
      ).join('\n')
      return `      <Slide layout="content" kicker="Section ${index + 1}" title="Atlas Visual Slide ${index + 1}">
        <svg viewBox="0 0 1120 360" width="100%" role="img" aria-label="Atlas diagram ${index + 1}">
          ${paths}
          <text x="40" y="60">Atlas slide ${index + 1} metric summary</text>
        </svg>
      </Slide>`
    }).join('\n')
    const largeCode = `import { Slide, SlideDeck } from '@sky/view'
export default function View({ data }: { data: { notes: string[] } }) {
  return (
    <SlideDeck title="Atlas Large Deck">
${slides}
    </SlideDeck>
  )
}`
    const largeData = JSON.stringify({
      notes: Array.from({ length: 1200 }, (_, i) => `Atlas note row ${i}: ${'x'.repeat(80)}`),
    })
    const parsed = AssignmentView.safeParse({ title: 'Atlas Large Deck', code: largeCode, data: largeData })
    const compiled = await compileView(largeCode)

    assert({
      given: 'a 50-slide deck with > 150k chars of TSX, > 100k chars of JSON data, and > 128 KB compiled output',
      should: 'pass schema validation and compile cleanly without hitting legacy 32k/64k/128k caps',
      actual: {
        codeOver60k: largeCode.length > 60_000,
        dataOver100k: largeData.length > 100_000,
        schemaOk: parsed.success,
        compileOk: compiled.ok,
        compiledOver128k: compiled.ok && Buffer.byteLength(compiled.compiled, 'utf8') > 128_000,
      },
      expected: {
        codeOver60k: true,
        dataOver100k: true,
        schemaOk: true,
        compileOk: true,
        compiledOver128k: true,
      },
    })
  },
)
