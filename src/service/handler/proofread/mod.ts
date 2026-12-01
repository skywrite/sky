import { Hono } from 'hono'
import type { Grammar } from '#lib/proofread/grammar.ts'
import type { Spelling } from '#lib/proofread/spelling.ts'
import type { ProofreadConfig } from '#shared/config/types.ts'

/**
 * Proofreading for every rich text input: the editor sends the paragraphs a person is writing and marks what comes
 * back. Spelling is answered here on the Mac; grammar goes to a model, and is skipped when the model is down or
 * slow. The page's side is web/client/editor/proofread.
 */

export interface ProofreadRoutesOptions {
  /** Production is Harper with the notebook's own names; a test scripts its findings. */
  spelling: Spelling
  /** Production is Qwen on Cerebras; a test scripts its fixes. */
  grammar: Grammar
  /** The Settings page's two switches, read live. Left out, both checks are on: a test that proofreads wants them. */
  settings?: () => ProofreadConfig
}

/** One request carries the paragraphs of one document; a paragraph past this is not prose a person is typing. */
const MAX_TEXTS = 500
const MAX_TEXT_CHARS = 10_000

export function createProofreadRoutes(options: ProofreadRoutesOptions): Hono {
  const app = new Hono()
  const allowed = (): ProofreadConfig => options.settings?.() ?? { spelling: true, grammar: true }

  // The page asks before it checks anything: with spelling off, the browser's own spell check stays in charge.
  app.get('/settings', (c) => c.json(allowed()))

  app.post('/spelling', async (c) => {
    const body = (await c.req.json().catch(() => null)) as { texts?: unknown } | null
    const texts = body?.texts
    if (!Array.isArray(texts) || !texts.every((text): text is string => typeof text === 'string')) {
      return c.json({ message: 'Send the paragraphs to check as a list of texts.' }, 400)
    }
    if (texts.length > MAX_TEXTS || texts.some((text) => text.length > MAX_TEXT_CHARS)) {
      return c.json(
        { message: `Spelling is checked ${MAX_TEXTS} paragraphs at a time, each up to ${MAX_TEXT_CHARS} characters.` },
        400,
      )
    }
    if (!allowed().spelling) return c.json({ findings: texts.map(() => []) })
    return c.json({ findings: await options.spelling.check(texts) })
  })

  app.post('/grammar', async (c) => {
    const body = (await c.req.json().catch(() => null)) as { text?: unknown } | null
    if (typeof body?.text !== 'string') return c.json({ message: 'Send the paragraph to check as text.' }, 400)
    // Switched off, nothing a person writes is sent to the model, whatever a page asks.
    if (!allowed().grammar) return c.json({ fixes: [], skipped: true })
    // A page that has moved on drops the request, and the model call goes with it.
    const fixes = await options.grammar.check(body.text, c.req.raw.signal)
    return c.json(fixes === null ? { fixes: [], skipped: true } : { fixes })
  })

  app.post('/words', async (c) => {
    const body = (await c.req.json().catch(() => null)) as { word?: unknown } | null
    if (typeof body?.word !== 'string') return c.json({ message: 'Send the word to add.' }, 400)
    try {
      await options.spelling.addWord(body.word)
      return c.json({ ok: true })
    } catch (error) {
      return c.json({ message: error instanceof Error ? error.message : String(error) }, 400)
    }
  })

  return app
}
