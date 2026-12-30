import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import * as path from 'node:path'
import { addGmailAccount, withGmail } from '#commands/all/google/email/lib/testGmail.ts'
import { SendPermissions } from '#lib/messaging/permissions.ts'
import { currentDraftVersion, type WritingDraftView } from '#lib/writingVoice/draftTypes.ts'
import { assert, test } from '#test'
import { ORIGINAL_DRAFT, WARM_DRAFT, writingDraftTestHost } from './draftsTestHelpers.ts'
import { createChatRoutes } from './mod.ts'

test('chat inline rewrite adopts an unsaved draft, passes selection focus, and rejects stale revisions', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'sky-chat-inline-rewrite-'))
  const instructions: string[] = []
  try {
    const host = writingDraftTestHost(root, {
      draft: (input) => {
        instructions.push(input.instruction ?? '')
        if (/shorter/i.test(input.instruction ?? '')) return 'Hi Jane,\n\nPlease review Atlas by Friday.\n\nThanks.'
        if (/warmer/i.test(input.instruction ?? '')) return WARM_DRAFT
        return ORIGINAL_DRAFT
      },
    })
    const app = createChatRoutes(host)
    const post = (url: string, body: unknown) =>
      app.request(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      })
    const first = await post('/main/messages', {
      message: 'Draft an email to Jane.',
      profile: 'test-thread-model',
      contextTokens: 0,
      saves: true,
    })
    const log = await first.text()
    if (!first.ok || log.includes('event: error')) throw new Error(log)
    const initial = ((await (await app.request('/main/drafts')).json()) as { drafts: WritingDraftView[] }).drafts[0]!
    assert({
      given: 'a fresh chat draft before any inline rewrite',
      should: 'start unsaved at version 1',
      actual: [initial.unsaved, initial.revision, currentDraftVersion(initial).text],
      expected: [true, 1, ORIGINAL_DRAFT],
    })

    const rewritten = await post(`/main/drafts/${initial.id}`, {
      action: 'rewrite',
      revision: initial.revision,
      instruction: 'Make it warmer',
    })
    const body = (await rewritten.json()) as { draft: WritingDraftView; text: string }
    assert({
      given: 'an inline rewrite on an unsaved draft',
      should: 'adopt the draft, save version 2 with the owner direction, and return the revised text',
      actual: [
        rewritten.status,
        body.draft.unsaved,
        body.draft.revision,
        body.text,
        currentDraftVersion(body.draft).direction,
        currentDraftVersion(body.draft).accepted,
      ],
      expected: [200, undefined, 2, WARM_DRAFT, 'Make it warmer', false],
    })

    const stale = await post(`/main/drafts/${body.draft.id}`, {
      action: 'rewrite',
      revision: 1,
      instruction: 'Make it shorter',
    })
    assert({
      given: 'an inline rewrite targeting an outdated revision',
      should: 'refuse with 409 without changing the draft',
      actual: stale.status,
      expected: 409,
    })

    const scoped = await post(`/main/drafts/${body.draft.id}`, {
      action: 'rewrite',
      revision: body.draft.revision,
      instruction: 'Make this shorter',
      selection: 'I would appreciate your review by Friday.',
    })
    const scopedBody = (await scoped.json()) as { draft: WritingDraftView }
    assert({
      given: 'an inline rewrite scoped to a highlighted excerpt',
      should: 'include the excerpt in the Ghostwriter instruction and keep a concise direction on the saved version',
      actual: [
        scoped.status,
        scopedBody.draft.revision,
        instructions.at(-1)?.includes('"I would appreciate your review by Friday."'),
        currentDraftVersion(scopedBody.draft).direction,
      ],
      expected: [200, 3, true, 'Make this shorter (on “I would appreciate your review by Friday.”)'],
    })
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('saving a provider draft or sending an unaccepted AI revision automatically accepts it for learning', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'sky-delivery-auto-accept-'))
  const permissions = new SendPermissions(root)
  try {
    await withGmail(
      (url, init) => {
        if (url.pathname.endsWith('/profile')) return { emailAddress: 'owner@example.com' }
        if (url.pathname.endsWith('/messages/send') && init?.method === 'POST') return { id: 'm1', threadId: 't1' }
        if (url.pathname.endsWith('/drafts') && init?.method === 'POST') return { id: 'd1', message: { id: 'm2' } }
        throw new Error(`Unexpected Google call: ${url.pathname}`)
      },
      async (context) => {
        const { secrets } = context
        await addGmailAccount(context, 'owner@example.com')
        await permissions.set({ provider: 'gmail', email: 'owner@example.com' }, true)
        const host = writingDraftTestHost(root, {
          draft: (input) => (/warmer/i.test(input.instruction ?? '') ? WARM_DRAFT : ORIGINAL_DRAFT),
        })
        const app = createChatRoutes({ ...host, sending: { permissions, secrets } })
        const post = (url: string, body: unknown) =>
          app.request(url, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body),
          })
        const first = await post('/main/messages', {
          message: 'Draft an email to Jane.',
          profile: 'test-thread-model',
          contextTokens: 0,
          saves: true,
        })
        const log = await first.text()
        if (!first.ok || log.includes('event: error')) throw new Error(log)
        const initial = ((await (await app.request('/main/drafts')).json()) as { drafts: WritingDraftView[] })
          .drafts[0]!
        const rewritten = (await (
          await post(`/main/drafts/${initial.id}`, {
            action: 'rewrite',
            revision: initial.revision,
            instruction: 'Make it warmer',
          })
        ).json()) as { draft: WritingDraftView }
        assert({
          given: 'an AI revision before delivery',
          should: 'remain unaccepted until the owner keeps or sends it',
          actual: currentDraftVersion(rewritten.draft).accepted,
          expected: false,
        })
        const review = (await (
          await post(`/main/drafts/${rewritten.draft.id}/send`, {
            action: 'review',
            revision: rewritten.draft.revision,
            destination: { kind: 'gmail', account: 'owner@example.com', to: 'jane@example.com', subject: 'Atlas' },
          })
        ).json()) as { approvalId: string }
        const sent = await post(`/main/drafts/${rewritten.draft.id}/send`, {
          action: 'send',
          approvalId: review.approvalId,
        })
        await host.writingDrafts.idle()
        const saved = await host.writingDrafts.require(rewritten.draft.id)
        const latest = currentDraftVersion(saved)
        assert({
          given: 'sending an unaccepted AI revision',
          should: 'mark that version accepted and attach its learning baseline',
          actual: [sent.status, latest.accepted, latest.learnFrom, latest.explanation],
          expected: [200, true, 1, 'Make it warmer'],
        })
      },
    )
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
