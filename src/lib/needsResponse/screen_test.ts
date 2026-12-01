import { createSecret } from '#lib/secrets/marshal.ts'
import { TestSecretsProvider } from '#lib/secrets/TestSecretsProvider.ts'
import { decisionModel } from '#shared/ai/decisions.ts'
import { assert, test } from '#test'
import { createNeedsResponseScreen } from './screen.ts'
import type { NeedsResponseCandidate, NeedsResponseKind, NeedsResponseScreenVerdict } from './types.ts'

const ONE_TO_ONE_NOTE = 'A name written with @ is a person being talked about, not the person being addressed.'

const candidate = (kind: NeedsResponseKind): NeedsResponseCandidate => ({
  id: `Slack:${kind}`,
  version: 'v1',
  source: 'Slack',
  medium: 'Slack',
  kind,
  senderName: 'Jane Doe',
  summary: 'Do we know why the Atlas leads keep missing the weekly update?',
  receivedAt: '2025-03-15T11:30:00Z',
  receivedLocal: '2025-03-15 11:30',
  ownerParticipated: true,
  transcript:
    '[2025-03-15 11:30] Jane Doe: Do we know why the Atlas leads keep missing the weekly update?\n\n@Alex Rivera\n\n- Late on Monday\n\n@Maya Lin\n\n- No post last week',
  target: null,
})

/** A screen whose model answers every question it is asked with the given probabilities. */
function fixture(answers: { needs_response: number; owner_addressed: number }) {
  const requests: { questions: Record<string, unknown> }[] = []
  const model = decisionModel('default', {
    secrets: new TestSecretsProvider({ 'typesafe/main': createSecret('tsk-test-key') }),
    fetch: (async (_url, init) => {
      const request = JSON.parse(String(init?.body)) as { questions: Record<string, unknown> }
      requests.push(request)
      return Response.json({
        model: 'jev-test',
        answers: Object.fromEntries(
          Object.keys(request.questions).map((key) => [
            key,
            { type: 'noul', noul: answers[key as keyof typeof answers] },
          ]),
        ),
        usage: { input_tokens: 100, output_tokens: 0 },
      })
    }) as typeof fetch,
  })
  // The sink keeps test calls out of the real usage log.
  return { requests, screen: createNeedsResponseScreen(model, () => {}) }
}

const asks = (request: { questions: Record<string, unknown> }) => ({
  questions: Object.keys(request.questions),
  saysNamesAreTalkedAbout: JSON.stringify(request.questions).includes(ONE_TO_ONE_NOTE),
})

test('the screen asks a one-to-one conversation only whether it needs a reply', async () => {
  const f = fixture({ needs_response: 0.7, owner_addressed: 0.1 })
  const verdict = await f.screen.assess({ candidate: candidate('dm'), ownerName: 'Sam Owner', today: '2025-03-15' })

  assert({
    given: 'a one-to-one message that names two other people with @',
    should: 'ask only whether it needs a reply, say the names are people being talked about, and count it as addressed',
    actual: { ...asks(f.requests[0]), verdict },
    expected: {
      questions: ['needs_response'],
      saysNamesAreTalkedAbout: true,
      verdict: { needsResponse: 0.7, ownerAddressed: 1 },
    },
  })
})

test('the screen asks every other conversation both questions', async () => {
  const kinds: NeedsResponseKind[] = ['group', 'mention', 'thread', 'inbox']
  const f = fixture({ needs_response: 0.7, owner_addressed: 0.1 })
  const verdicts: (NeedsResponseScreenVerdict | null)[] = []
  for (const kind of kinds) {
    verdicts.push(await f.screen.assess({ candidate: candidate(kind), ownerName: 'Sam Owner', today: '2025-03-15' }))
  }

  assert({
    given: 'the same message in a group chat, an @mention, a channel thread, and an email',
    should: 'ask both questions without the one-to-one note and return both answers',
    actual: { asked: f.requests.map(asks), verdicts },
    expected: {
      asked: kinds.map(() => ({ questions: ['needs_response', 'owner_addressed'], saysNamesAreTalkedAbout: false })),
      verdicts: kinds.map(() => ({ needsResponse: 0.7, ownerAddressed: 0.1 })),
    },
  })
})

test('the screen versions one-to-one verdicts apart from the rest', () => {
  const { screen } = fixture({ needs_response: 0.7, owner_addressed: 0.7 })
  const others = (['group', 'mention', 'thread', 'inbox'] as const).map((kind) => screen.version(candidate(kind)))

  assert({
    given: 'one candidate of each kind',
    should: 'give one-to-one conversations their own version and every other kind a shared one',
    actual: { shared: new Set(others).size, oneToOneDiffers: !others.includes(screen.version(candidate('dm'))) },
    expected: { shared: 1, oneToOneDiffers: true },
  })
})
