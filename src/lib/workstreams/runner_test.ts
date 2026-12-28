import { spyOn } from 'bun:test'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import * as path from 'node:path'
import type { LanguageModelV4GenerateResult } from '@ai-sdk/provider'
import { MockLanguageModelV4 } from 'ai/test'
import * as models from '#shared/ai/models.ts'
import { assert, test } from '#test'
import { draftWorkstream } from './ai.ts'
import { runAssignment } from './runner.ts'
import { WorkstreamStore } from './store.ts'
import { SkySchema, type WorkstreamRecord } from './types.ts'

const NOW = '2025-03-15 09:00'
async function fixture(
  run: (store: WorkstreamStore, work: WorkstreamRecord, root: string) => Promise<void>,
): Promise<void> {
  const root = await mkdtemp(path.join(tmpdir(), 'sky-workstreams-run-'))
  const content = path.join(root, 'state', 'content')
  const store = new WorkstreamStore(
    path.join(content, 'workstreams'),
    path.join(root, 'state'),
    root,
    undefined,
    content,
  )
  try {
    const work = await store.create({ title: 'Atlas pilot', outcome: 'Complete a useful pilot.' }, NOW)
    await run(store, work, root)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}

function completion(
  text: string,
  finishReason: 'stop' | 'length' | 'content-filter' = 'stop',
): LanguageModelV4GenerateResult {
  return {
    content: [{ type: 'text', text }],
    finishReason: { unified: finishReason, raw: finishReason },
    usage: {
      inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 },
      outputTokens: { total: 1, text: 1, reasoning: 0 },
    },
    warnings: [],
  }
}

async function withMockModels(run: (resolved: ReturnType<typeof spyOn>) => Promise<void>): Promise<void> {
  const selected = spyOn(models, 'getProfile').mockReturnValue({ provider: 'openai', model: 'test-model' })
  const resolved = spyOn(models, 'resolveProfile')
  try {
    await run(resolved)
  } finally {
    resolved.mockRestore()
    selected.mockRestore()
  }
}

test('initial capture rejects invalid model output before returning a proposal', async () => {
  await withMockModels(async (resolved) => {
    const invalidDraft = {
      title: 'Prepare the Atlas pilot',
      outcome: '',
      understanding: 'The owner wants a clear starting point.',
      unknowns: ['Which customers should participate?'],
      activities: [],
      decisions: [],
      relationships: [],
      suggestions: [],
      subworkstreams: [],
    }
    resolved.mockReturnValue({
      model: new MockLanguageModelV4({ doGenerate: completion(JSON.stringify(invalidDraft)) }),
    })
    const error = await draftWorkstream({ objective: 'Prepare the Atlas pilot.' }).then(
      () => null,
      (failure: unknown) => failure,
    )
    assert({
      given: 'a fast model response whose outcome is missing',
      should: 'retain local schema validation instead of accepting an unusable proposal',
      actual: error instanceof Error && error.name === 'ZodError',
      expected: true,
    })
  })
})

test('an old project with a saved grant cannot be run by any assignment entry point', () =>
  fixture(async (store, work) => {
    const settings = SkySchema.parse({ mode: 'drive' })
    const grantDir = path.join(store.stateDir, 'permissions')
    await mkdir(grantDir, { recursive: true })
    await writeFile(path.join(grantDir, work.id + '.json'), JSON.stringify(settings))
    const file = path.join(store.contentRoot, work.path)
    const original = await readFile(file, 'utf8')
    const legacy = original.replace('---', '---\nsky:\n  mode: drive')
    await writeFile(file, legacy)
    const current = (await store.get(work.id))!
    let calls = 0
    const attempts: string[] = []
    for (const trigger of ['manual', 'scheduled', 'context'] as const) {
      try {
        await runAssignment({
          store,
          id: work.id,
          now: NOW,
          trigger,
          draft: async () => {
            calls++
            throw new Error('Unexpected draft')
          },
        })
        attempts.push('started')
      } catch (error) {
        attempts.push((error as Error).message)
      }
    }
    assert({
      given: 'a saved project, including its pre-upgrade execution settings',
      should: 'ignore old authority and leave the source, history and decisions alone',
      actual: [
        current.sky,
        attempts,
        calls,
        (await store.runs(work.id)).length,
        (await readFile(file, 'utf8')) === legacy,
        await store.configureSky(work.id, settings, current.revision).then(
          () => true,
          () => false,
        ),
      ],
      expected: [undefined, Array(3).fill('Agent assignment not found.'), 0, 0, true, false],
    })
  }))
