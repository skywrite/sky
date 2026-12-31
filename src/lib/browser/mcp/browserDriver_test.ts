import { assert, test } from '#test'
import { browserNavigationUrl, firstUrl } from './browserDriver.ts'

test('Slack archive links keep their workspace and conversation in the web client', () => {
  assert({
    given: 'a Slack message, a private channel and a direct message',
    should: 'change only the archive path to the browser route',
    actual: [
      browserNavigationUrl('https://atlas.slack.com/archives/C0ATLAS001/p1700000000000000').href,
      browserNavigationUrl('https://atlas.enterprise.slack.com/archives/G0ATLAS002/').href,
      browserNavigationUrl('https://atlas.slack-gov.com/archives/D0ATLAS003').href,
    ],
    expected: [
      'https://atlas.slack.com/messages/C0ATLAS001/p1700000000000000',
      'https://atlas.enterprise.slack.com/messages/G0ATLAS002/',
      'https://atlas.slack-gov.com/messages/D0ATLAS003',
    ],
  })
})

test('browser navigation leaves other URLs alone', () => {
  const unchanged = [
    'https://atlas.slack.com.example/archives/C0ATLAS001',
    'https://notslack.com/archives/C0ATLAS001',
    'https://atlas.slack.com:8443/archives/C0ATLAS001',
    'http://atlas.slack.com/archives/C0ATLAS001',
    'https://atlas.slack.com/archives/C0ATLAS001/settings',
    'https://atlas.slack.com/messages/C0ATLAS001',
    'https://app.slack.com/client/T0ATLAS001/C0ATLAS001',
    'https://atlas.slack.com/signin?next=/archives/C0ATLAS001',
  ]
  assert({
    given: 'lookalike hosts, nonstandard origins, other routes and existing web links',
    should: 'preserve the original destination',
    actual: unchanged.map((address) => browserNavigationUrl(address).href),
    expected: unchanged,
  })
})

test('the first address in a task is where it starts', () => {
  assert({
    given: 'a task naming an address mid-sentence, and one naming none',
    should: 'find the address and only the address',
    actual: [firstUrl('Go to https://www.atlas.example/ , sign in, and download.'), firstUrl('Download my tax forms.')],
    expected: ['https://www.atlas.example/', undefined],
  })
})

test('sentence punctuation is not part of the starting address', () => {
  assert({
    given: 'addresses ending a sentence, wrapped in code, or carrying a query',
    should: 'remove prose delimiters without changing the URL path or query',
    actual: [
      firstUrl('Open https://www.atlas.example. Then sign in.'),
      firstUrl('Open https://www.atlas.example/documents, then download.'),
      firstUrl('Open `https://www.atlas.example/documents` now.'),
      firstUrl('Open https://www.atlas.example/documents?year=2025&format=pdf.'),
      firstUrl('Open https://www.atlas.example/statement.pdf'),
    ],
    expected: [
      'https://www.atlas.example',
      'https://www.atlas.example/documents',
      'https://www.atlas.example/documents',
      'https://www.atlas.example/documents?year=2025&format=pdf',
      'https://www.atlas.example/statement.pdf',
    ],
  })
})
