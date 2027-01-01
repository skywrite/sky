import { Hono } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { z } from 'zod'
import type { SecretsProvider } from '#lib/secrets/SecretsProvider.ts'
import type { WritingDraftStore } from '#lib/writingVoice/drafts.ts'
import { fetchRecentSentSamples, type SentWritingSample } from '#lib/writingVoice/sentSamples.ts'
import {
  CompactionSchema,
  DraftInputSchema,
  EditInputSchema,
  RulesSaveMetaSchema,
  WritingVoiceError,
} from '#lib/writingVoice/types.ts'
import { runWithUsageSource } from '#shared/ai/usageLog.ts'

const ReviewedCompactSchema = CompactionSchema.extend({
  rulesRevision: z.string().min(1),
  editRevisions: z.record(z.string(), z.string()),
})

const SeedRequestSchema = z.object({
  fromSent: z.boolean().optional(),
  samples: z
    .array(
      z.object({
        medium: z.string().trim().min(1).max(80).default('Message'),
        text: z.string().trim().min(1).max(20_000),
      }),
    )
    .max(10)
    .optional(),
})

export function createWritingVoiceRoutes(
  drafts: WritingDraftStore,
  options?: {
    secrets?: SecretsProvider
    fetchSentSamples?: () => Promise<{ samples: SentWritingSample[]; sources: string[] }>
  },
): Hono {
  const { voice, learning } = drafts
  const app = new Hono()
  app.use('*', bodyLimit({ maxSize: 256 * 1024 }))
  app.use('*', async (c, next) => {
    const origin = c.req.header('Origin')
    if (
      c.req.method !== 'GET' &&
      ((origin && origin !== new URL(c.req.url).origin) || c.req.header('Sec-Fetch-Site') === 'cross-site')
    )
      return c.json({ message: 'Open Sky directly to update your writing voice.' }, 403)
    await next()
  })
  app.onError((error, c) =>
    c.json(
      {
        message: error instanceof z.ZodError ? 'Check the writing voice fields and try again.' : error.message,
      },
      error instanceof WritingVoiceError ? error.status : error instanceof z.ZodError ? 400 : 500,
    ),
  )
  app.get('/', async (c) => c.json(await voice.status()))
  app.get('/edits', async (c) => c.json({ edits: await learning.edits(c.req.query('source')) }))
  app.put('/rules', async (c) => {
    const input = RulesSaveMetaSchema.extend({
      text: z.string().max(80_000),
      revision: z.string(),
    }).parse(await c.req.json())
    const { text, revision, ...meta } = input
    return c.json(await voice.store.saveRules(text, revision, meta))
  })
  app.get('/history', async (c) => c.json({ versions: await voice.store.history() }))
  app.post('/history/:id/restore', async (c) => {
    const input = z.object({ revision: z.string() }).parse(await c.req.json())
    return c.json(await voice.store.restoreVersion(c.req.param('id'), input.revision))
  })
  app.post('/organize', async (c) => c.json(await runWithUsageSource('me:voice:compact', () => voice.organize())))
  app.post('/draft', async (c) => {
    const input = DraftInputSchema.parse(await c.req.json())
    return c.json(await runWithUsageSource('me:voice:draft', () => voice.draft(input, c.req.raw.signal)))
  })
  app.post('/edits', async (c) => {
    const input = EditInputSchema.omit({ source: true }).parse(await c.req.json())
    // The pane shows the question next, so this request waits for it.
    const edit = await runWithUsageSource('me:voice:learn', async () => {
      const captured = await learning.capture({ ...input, source: 'settings' })
      return captured ? learning.prepare(captured.edit) : null
    })
    return c.json({ edit })
  })
  app.post('/edits/:id/prepare', async (c) =>
    c.json({
      edit: await runWithUsageSource('me:voice:learn', () => learning.prepare(c.req.param('id'))),
    }),
  )
  app.post('/edits/:id/answer', async (c) => {
    const input = z
      .object({
        revision: z.string(),
        option: z.number().int().min(0).max(1).optional(),
        text: z.string().max(4000).optional(),
      })
      .parse(await c.req.json())
    return c.json({
      edit: await runWithUsageSource('me:voice:learn', () => learning.answer(c.req.param('id'), input.revision, input)),
    })
  })
  app.post('/edits/:id/dismiss', async (c) => {
    const input = z.object({ revision: z.string() }).parse(await c.req.json())
    return c.json({ edit: await learning.dismiss(c.req.param('id'), input.revision) })
  })
  app.post('/edits/:id/restore', async (c) => {
    const input = z.object({ revision: z.string() }).parse(await c.req.json())
    return c.json({ edit: await learning.restore(c.req.param('id'), input.revision) })
  })
  app.put('/edits/:id/lesson', async (c) => {
    const input = z
      .object({
        revision: z.string(),
        text: z.string().trim().min(1).max(1600),
        scope: z.string().trim().min(1).max(300),
      })
      .parse(await c.req.json())
    return c.json({
      edit: await learning.updateLesson(c.req.param('id'), input.revision, { text: input.text, scope: input.scope }),
    })
  })
  app.post('/compact/preview', async (c) =>
    c.json(await runWithUsageSource('me:voice:compact', () => voice.previewCompact())),
  )
  app.post('/compact', async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>
    const reviewed = body && 'rulesRevision' in body ? ReviewedCompactSchema.parse(body) : undefined
    return c.json(await runWithUsageSource('me:voice:compact', () => voice.compact(true, reviewed)))
  })
  app.post('/seed', async (c) => {
    const input = SeedRequestSchema.parse(await c.req.json())
    let samples = input.samples ?? []
    let sources: string[] = []
    if (input.fromSent) {
      const loader = options?.fetchSentSamples ?? (() => fetchRecentSentSamples({ secrets: options?.secrets }))
      const fetched = await loader()
      samples = fetched.samples
      sources = fetched.sources
      if (!samples.length) {
        throw new WritingVoiceError(
          'No recent sent messages were found in Gmail or Slack. Connect an account under Settings → Connections, or paste a few samples instead.',
          400,
        )
      }
    }
    const result = await runWithUsageSource('me:voice:learn', () => voice.seed(samples))
    return c.json({ ...result, sampleCount: samples.length, sources })
  })
  return app
}
