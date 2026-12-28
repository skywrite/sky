import { assert, test } from '#test'
import { createPresentationHub, isValidLocalStageUrl, PresentationSessionKey } from './present.ts'

test('PresentationSessionKey and isValidLocalStageUrl enforce strict local stage boundaries', () => {
  assert({
    given: 'valid and invalid session keys and stage URLs',
    should: 'accept only canonical kept/agent session keys and loopback stage URLs',
    actual: {
      keys: [
        PresentationSessionKey.safeParse('kept:q1-plan').success,
        PresentationSessionKey.safeParse('agent:atlas:weekly-cut').success,
        PresentationSessionKey.safeParse('agent:../etc:bad').success,
        PresentationSessionKey.safeParse('other:foo').success,
      ],
      urls: [
        isValidLocalStageUrl('http://127.0.0.1:4173/apps/q1-plan/stage'),
        isValidLocalStageUrl('http://127.0.0.1:4173/slides/q1-plan/stage'),
        isValidLocalStageUrl('http://localhost:8080/agents/atlas/apps/q1-plan/stage'),
        isValidLocalStageUrl('https://evil.example/apps/q1-plan/stage'),
        isValidLocalStageUrl('http://127.0.0.1:4173/settings'),
      ],
    },
    expected: {
      keys: [true, true, false, false],
      urls: [true, true, true, false, false],
    },
  })
})

test('createPresentationHub merges state updates and broadcasts to SSE subscribers', () => {
  const hub = createPresentationHub()
  const received: string[] = []
  const decoder = new TextDecoder()
  const controller = {
    enqueue(chunk: Uint8Array) {
      received.push(decoder.decode(chunk))
    },
  } as unknown as ReadableStreamDefaultController<Uint8Array>

  const unsubscribe = hub.subscribe('kept:q1-plan', controller)
  hub.publish('kept:q1-plan', {
    type: 'state',
    state: { index: 2, theme: 'editorial', sharedState: { plan: 'two-feb' } },
    senderId: 'presenter',
  })
  hub.publish('kept:q1-plan', {
    type: 'state',
    state: { sharedState: { growthPct: 5.5 } },
    senderId: 'presenter',
  })
  unsubscribe()

  assert({
    given: 'sequential state patches published to a session',
    should: 'merge state keys and stream every event to active subscribers',
    actual: {
      state: hub.getState('kept:q1-plan'),
      eventCount: received.length,
      containsEditorial: received[0]?.includes('"editorial"') ?? false,
    },
    expected: {
      state: { index: 2, theme: 'editorial', sharedState: { plan: 'two-feb', growthPct: 5.5 } },
      eventCount: 2,
      containsEditorial: true,
    },
  })
})
