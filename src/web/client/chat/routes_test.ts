import { assert, test } from '#test'
import { chatHref, chatRouteOf, threadHref } from './routes.ts'

test('threadHref keeps the chat in the path and a return destination separate', () => {
  assert({
    given: 'a chat from a reply and a chat from a day',
    should: 'use the same live thread route',
    actual: [threadHref('nr-sample'), threadHref('example', '/')],
    expected: ['/thread/nr-sample', '/thread/example?returnTo=%2F'],
  })
})

test('chatHref builds /<day>/chats/<subpath> URLs for root chats, branches, and reply threads', () => {
  assert({
    given: 'notebook paths for a root chat, nested branch, reply thread, meeting, and people file',
    should: 'return dedicated chat routes for chats and null for other files',
    actual: [
      chatHref('time/2026/W05/01-27/actions/ai-chats/14-12_Atlas-Launch.md'),
      chatHref('time/2026/01/26-01/01-27/actions/ai-chats/14-12_Atlas/15-00_Branch [1].md'),
      chatHref('time/2026/W05/01-27/actions/ai-chats/14-12_Atlas/_threads/15-05_Reply.md'),
      chatHref('time/2026/W05/01-27/actions/meetings/11-00_Sync.md'),
      chatHref('people/Jane-Doe.md'),
    ],
    expected: [
      '/2026-01-27/chats/14-12_Atlas-Launch',
      '/2026-01-27/chats/14-12_Atlas/15-00_Branch%20%5B1%5D',
      '/2026-01-27/chats/14-12_Atlas/_threads/15-05_Reply',
      null,
      null,
    ],
  })
})

test('chatRouteOf parses saved chat routes and rejects malformed, traversal, or _api paths', () => {
  assert({
    given: 'valid root/branch/trailing-slash URLs and invalid or unsafe paths',
    should: 'parse valid chat routes safely without throwing and reject unsafe ones',
    actual: {
      root: chatRouteOf('/2026-01-27/chats/14-12_Atlas-Launch'),
      trailing: chatRouteOf('/2026-01-27/chats/14-12_Atlas-Launch/'),
      nested: chatRouteOf('/2026-01-27/chats/14-12_Atlas/15-00_Branch%20%5B1%5D'),
      thread: chatRouteOf('/2026-01-27/chats/14-12_Atlas/_threads/15-05_Reply'),
      api: chatRouteOf('/2026-01-27/chats/_api'),
      apiChild: chatRouteOf('/2026-01-27/chats/_api/test'),
      traversal: chatRouteOf('/2026-01-27/chats/..%2Fsecret'),
      badEncoding: chatRouteOf('/2026-01-27/chats/%E0%A4%A'),
      empty: chatRouteOf('/2026-01-27/chats/'),
      other: chatRouteOf('/2026-01-27/meetings/11-00_Sync'),
    },
    expected: {
      root: { ymd: '2026-01-27', slug: '14-12_Atlas-Launch' },
      trailing: { ymd: '2026-01-27', slug: '14-12_Atlas-Launch' },
      nested: { ymd: '2026-01-27', slug: '14-12_Atlas/15-00_Branch [1]' },
      thread: { ymd: '2026-01-27', slug: '14-12_Atlas/_threads/15-05_Reply' },
      api: null,
      apiChild: null,
      traversal: null,
      badEncoding: null,
      empty: null,
      other: null,
    },
  })
})
