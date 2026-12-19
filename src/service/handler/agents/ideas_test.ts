import { assert, test } from '#test'
import type { SearchKind } from '../search/types.ts'
import { notebookIdeas } from './ideas.ts'

const entry = (
  relativePath: string,
  kind: SearchKind = 'note',
  date = '2031-01-01',
  body = 'Prepare a press release.',
) => ({
  result: { relativePath, kind, title: relativePath, href: '/explorer/' + relativePath, properties: [], date },
  body,
})

test('notebook suggestions use only eligible owner entries, with a bounded set of supporting notes', () => {
  const suggestions = notebookIdeas([
    entry('agents/atlas/draft.md'),
    entry('Agents/avery/draft.md'),
    entry('ai/session.md'),
    entry('chat.md', 'chat'),
    entry('contact.md', 'person'),
    entry('message.md', 'message'),
    entry('first.md'),
    entry('second.md', 'goal', '2031-02-01'),
    entry('third.md', 'project', '2031-03-01'),
    entry('fourth.md', 'meeting', '2031-04-01'),
    entry('terms.md', 'decision', '2031-05-01', 'Review a contract.'),
  ])
  assert({
    given: 'two topics and a mix of meeting notes, projects and private records',
    should: 'return recent supporting evidence for each topic with no access to agent notebooks or chats',
    actual: [
      suggestions.map((i) => [i.matches, i.sources?.map((s) => s.title)]),
      notebookIdeas([entry('single.md'), entry('single.md')]),
      notebookIdeas([
        entry('agents/atlas/draft.md'),
        entry('ai/log.md'),
        entry('chat.md', 'chat'),
        entry('inbox.md', 'message'),
      ]),
      notebookIdeas([]),
    ],
    expected: [[[4, ['fourth.md', 'third.md', 'second.md']]], [], [], []],
  })
})
