import { readdir, readFile } from 'node:fs/promises'
import * as path from 'node:path'
import { Hono } from 'hono'
import { loadResumeSession } from '#shared/models/Chat/ChatStore/mod.ts'
import { assert, test } from '#test'
import { referenceClipUrl, splitChatFiles, withChatFiles } from '#universal/ai/chatFiles.ts'
import { DECK, referenceFixture } from '../made/reference/testHelpers.ts'
import { FILE_CHAT_PREFS, fileChatHost } from './filesTestHelpers.ts'
import { createChatRoutes } from './mod.ts'

/** A chat beside the made-up Reference Files, with what the model and the pasted-link check were given. */
async function withChat(run: (f: Awaited<ReturnType<typeof chatWithReferences>>) => Promise<void>) {
  const f = await chatWithReferences()
  try {
    await run(f)
  } finally {
    await f.dispose()
  }
}

async function chatWithReferences() {
  const references = await referenceFixture()
  // The chat's notebook is the one the notes are in.
  const chat = fileChatHost(references.config.DIR_BASE)
  const heard: string[] = []
  const app = new Hono().route(
    '/chat',
    createChatRoutes({
      ...chat.host,
      referenceFiles: references.references,
      onMessage: (_id, message) => heard.push(message),
    }),
  )
  const keep = async (what: { made: string } | { note: string }) =>
    ((await (await references.post('/keep', what)).json()) as { id: string }).id
  const send = async (id: string, message: string) => {
    const response = await app.request(`/chat/${id}/messages`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ ...FILE_CHAT_PREFS, message }),
    })
    const body = await response.text()
    return { status: response.status, body, turn: chat.sessions.get(id)?.turns[0]?.content ?? '' }
  }
  /** What the model was given with a message: its texts together, and its files by name. */
  const given = (call: number) => {
    const content = chat.calls[call]?.findLast((message) => message.role === 'user')?.content
    const parts = Array.isArray(content) ? content : []
    return {
      text: parts.flatMap((part) => (part.type === 'text' ? part.text : [])).join('\n'),
      files: parts.flatMap((part) => (part.type === 'file' ? `${part.filename} ${part.mediaType}` : [])),
    }
  }
  return { ...references, chat, app, heard, keep, send, given }
}

const clip = (id: string, name: string) => withChatFiles('', [{ name, url: referenceClipUrl(id) }])

test('a chat starts from a deck, a note and pictures at once', () =>
  withChat(async (f) => {
    const [deck, note, pictures] = [
      await f.keep({ made: 'deck' }),
      await f.keep({ note: f.note }),
      await f.keep({ made: 'pictures' }),
    ]
    await f.list()
    const before = (await f.list()).map((item) => item.id)
    const sent = await f.send(
      'demo',
      ['Make next week’s update.', clip(deck, 'Deck'), clip(note, 'Note'), clip(pictures, 'Pictures')].join('\n\n'),
    )
    const { text, files } = f.given(0)
    const kept = splitChatFiles(sent.turn)
    assert({
      given: 'a message carrying a deck in Google, a note and two pictures',
      should: 'give the model the address, the words and the pictures, and tell it to leave them as they are',
      actual: [
        sent.status,
        text.includes(
          `"Atlas weekly update". The person keeps it to start new things from. It is in Google Slides: ${DECK}`,
        ),
        text.includes('Pack a charger and a raincoat.'),
        text.split('leave this as it is unless they ask you to change it').length - 1,
        files,
      ],
      expected: [
        200,
        true,
        true,
        3,
        ['2026-01-27_Chat_beach-house-1.png image/png', '2026-01-27_Chat_beach-house-2.png image/png'],
      ],
    })
    assert({
      given: 'the same message as the chat keeps it',
      should: 'link the deck and the note where they live, keep copies of the pictures, and count the note as read',
      actual: [kept.text, kept.files, (await readdir(path.join(f.config.DIR_BASE, 'attachments/2026/01/27'))).sort()],
      expected: [
        'Make next week’s update.',
        [
          { name: 'Atlas weekly update', url: DECK },
          { name: 'Travel checklist', url: '/explorer/library/travel/Checklist.md' },
          { name: 'beach-house-1.png', url: '/chat/files/2026-01-27/2026-01-27_Chat_beach-house-1.png' },
          { name: 'beach-house-2.png', url: '/chat/files/2026-01-27/2026-01-27_Chat_beach-house-2.png' },
        ],
        ['2026-01-27_Chat_beach-house-1.png', '2026-01-27_Chat_beach-house-2.png'],
      ],
    })
    const saved = await loadResumeSession(f.chat.snapshotPath('demo'), { baseDir: f.config.DIR_BASE, snapshot: true })
    assert({
      given: 'the chat as it is saved',
      should: 'say it read the note, and hold the two pictures',
      actual: [
        (await readFile(f.chat.snapshotPath('demo'), 'utf8')).includes('library/travel/Checklist'),
        saved.attachments?.length,
      ],
      expected: [true, 2],
    })
    assert({
      given: 'a deck that rode along rather than a link the person pasted',
      should: 'not count as a go to change it',
      actual: f.heard,
      expected: ['Make next week’s update.'],
    })
    await f.send('other', clip(deck, 'Deck'))
    assert({
      given: 'the deck used in another chat, with no words',
      should: 'come first from then on, and say what the message is for',
      actual: [
        before,
        (await f.list()).map((item) => item.id),
        splitChatFiles(f.chat.sessions.get('other')!.turns[0]!.content).text,
      ],
      expected: [[pictures, note, deck], [deck, note, pictures], 'Start something new from this.'],
    })
  }))

test('a message sent again after a restart still starts from the same things', () =>
  withChat(async (f) => {
    const deck = await f.keep({ made: 'deck' })
    const note = await f.keep({ note: f.note })
    const first = await f.send('demo', `Go.\n\n${clip(deck, 'Deck')}\n\n${clip(note, 'Note')}`)
    await f.post(`/remove/${encodeURIComponent(note)}`)
    const again = await f.send('again', first.turn)
    assert({
      given: 'the message as the chat kept it, after its note has left Reference Files',
      should: 'give the model the same again and keep the same message',
      actual: [
        again.status,
        again.turn === first.turn,
        f.given(1).text.includes(DECK),
        f.given(1).text.includes('Pack a charger and a raincoat.'),
      ],
      expected: [200, true, true, true],
    })
  }))

test('what cannot be read is shown, and what is not there is said', () =>
  withChat(async (f) => {
    await f.add(new File([new Uint8Array([80, 75, 3, 4, 0, 0, 0, 0])], 'Atlas pitch.key'))
    const [pitch] = await f.list()
    const shown = await f.send('demo', clip(pitch!.id, 'Atlas pitch'))
    const { text, files } = f.given(0)
    const note = await f.keep({ note: f.note })
    await f.post(`/remove/${encodeURIComponent(note)}`)
    const removed = await f.send('two', clip(note, 'Travel checklist'))
    assert({
      given: 'a Keynote file, which Sky cannot read but has a picture of, and a note no longer kept',
      should: 'send the picture and say why, keep a copy, and refuse the second by name',
      actual: [
        shown.status,
        text.includes('These are pictures of its pages.'),
        files,
        splitChatFiles(shown.turn).files,
        removed.status,
        JSON.parse(removed.body).message,
        f.chat.calls.length,
      ],
      expected: [
        200,
        true,
        ['2026-01-27_Chat_Atlas-pitch.key image/jpeg'],
        [{ name: 'Atlas pitch.key', url: '/chat/files/2026-01-27/2026-01-27_Chat_Atlas-pitch.key' }],
        400,
        '“Travel checklist” is no longer in Reference Files. Remove it from the message and send again.',
        1,
      ],
    })
  }))
