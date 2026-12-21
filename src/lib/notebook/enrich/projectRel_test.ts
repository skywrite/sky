import { OPUS } from '#shared/ai/models.ts'
import { assert, test } from '#test'
import { PlainDateTime } from '#universal/dates/nbdt/mod.ts'
import type { MessageRecord } from './corpus.ts'
import { previewProjectRel } from './projectRel.ts'

const atlas = {
  ref: 'projects/Atlas',
  intent: 'Launch the pilot.',
  outcome: 'Partner signs.',
  since: '2031-03-03 10:00',
}
const at = new PlainDateTime('2031-03-05 14:00')
const history = { openProjectsAt: () => [atlas] }
const body = 'The partner approved the terms. Signature is pending.'
const link = {
  ref: atlas.ref,
  reason: 'Approval clears the way for signature.',
  quote: 'The partner approved the terms.',
}

test('project proposals reach unnamed work and use only prior evidence from the same opening', async () => {
  const record = (date: string, to = 'pilot', medium = 'slack'): MessageRecord => ({
    path: 'thread.md',
    date,
    medium,
    to,
    rel: ['projects/atlas', 'projects/Closed'],
    tags: [],
    body: 'Hidden history',
  })
  const existing = [{ ref: 'Jane Doe' }, { ref: 'projects/Closed', reason: 'Saved explanation' }]
  const preview = await previewProjectRel(
    history,
    {
      at,
      medium: 'slack',
      conversation: 'pilot',
      body: body + '\n<!-- old advice -->',
      existing,
    },
    {
      loadCorpus: async () => ({
        records: [
          record('2031-03-01'),
          record('2031-03-03'),
          record('2031-03-04'),
          record('2031-03-05'),
          record('2031-03-06'),
          record('2031-03-04', 'other'),
          record('2031-03-04', 'pilot', 'email'),
        ],
      }),
      ask: async ({ prompt }, model) => {
        assert({
          given: 'prior links before reopening, same-day and future activity, other conversations and saved labels',
          should: 'give Opus only the eligible brief, prior count and visible source',
          actual: [model, JSON.parse(prompt)],
          expected: [
            OPUS,
            {
              at: at.toString(),
              projects: [{ ref: atlas.ref, purpose: atlas.intent, success: atlas.outcome, priorLinks: 1 }],
              activity: body,
            },
          ],
        })
        return {
          links: [
            { ...link, ref: 'projects/Closed' },
            { ...link, ref: 'projects/Invented' },
            { ...link, ref: 'projects/atlas' },
            { ...link, quote: 'Partner signs.' },
            { ...link, quote: 'old advice' },
            { ...link, quote: '' },
            { ...link, reason: '  ' },
            link,
            link,
          ],
        }
      },
    },
  )
  assert({
    given: 'a proposed link without a project name in the activity',
    should: 'require an exact eligible ref, explanation and verbatim source evidence, retaining the saved comparison',
    actual: preview,
    expected: {
      at: at.toString(),
      eligible: [atlas.ref],
      existing: [existing[1]],
      ineligible: [existing[1]],
      proposed: [link],
      rejected: 8,
    },
  })
})

test('an offline check, empty source or empty roster never calls a provider', async () => {
  const unavailable = async (): Promise<never> => {
    throw new Error('Unexpected call')
  }
  const activity = { at, medium: 'slack', conversation: 'pilot', body }
  const services = { loadCorpus: unavailable, ask: unavailable }
  const offline = await previewProjectRel(history, activity, { ...services, offline: true })
  const blank = await previewProjectRel(history, { ...activity, body: '<!-- nothing -->' }, services)
  const none = await previewProjectRel({ openProjectsAt: () => [] }, activity, services)
  assert({
    given: 'offline, hidden-only and no eligible projects',
    should: 'distinguish skipping judgment from having nothing to link',
    actual: [offline.proposed, blank.proposed, none.proposed],
    expected: [undefined, [], []],
  })
})

test('a deliberate abstention is distinct from a failed judgment', async () => {
  const activity = { at, body }
  const result = await previewProjectRel(history, activity, { ask: async () => ({ links: [] }) })
  const failed = await previewProjectRel(history, activity, {
    ask: async () => {
      throw new Error('Provider unavailable')
    },
  }).catch((e: Error) => e.message)
  assert({
    given: 'an empty answer and an unavailable model',
    should: 'surface the error for the latter',
    actual: [result.proposed, result.rejected, failed],
    expected: [[], 0, 'Provider unavailable'],
  })
})
