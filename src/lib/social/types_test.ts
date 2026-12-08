import { assert, test } from '#test'
import {
  detectSocialNetwork,
  instagramProfileUrl,
  socialImportFromLinkedIn,
  socialProfileUrl,
  xProfileUrl,
} from './types.ts'

test('Social URL helpers detect and normalize LinkedIn, X, and Instagram profiles', () => {
  assert({
    given: 'pasted profile URLs across supported and unsupported domains',
    should: 'detect the right network or return null',
    actual: [
      detectSocialNetwork('https://www.linkedin.com/in/jane-doe/'),
      detectSocialNetwork('https://x.com/jane_doe'),
      detectSocialNetwork('https://mobile.twitter.com/jane_doe'),
      detectSocialNetwork('instagram.com/jane.doe/'),
      detectSocialNetwork('https://example.com/jane'),
    ],
    expected: ['linkedin', 'x', 'x', 'instagram', null],
  })

  assert({
    given: 'handles and URLs for X and Instagram',
    should: 'normalize each to its canonical profile URL',
    actual: [
      xProfileUrl('@jane_doe'),
      xProfileUrl('https://twitter.com/jane_doe/'),
      instagramProfileUrl('@jane.doe'),
      instagramProfileUrl('https://instagram.com/jane.doe'),
      socialProfileUrl('linkedin', 'https://linkedin.com/in/jane-doe'),
    ],
    expected: [
      'https://x.com/jane_doe',
      'https://x.com/jane_doe',
      'https://www.instagram.com/jane.doe/',
      'https://www.instagram.com/jane.doe/',
      'https://www.linkedin.com/in/jane-doe/',
    ],
  })

  const rejected = [
    () => xProfileUrl('https://x.com/home'),
    () => xProfileUrl('https://x.com/jane_doe/status/123'),
    () => xProfileUrl('this_handle_is_far_too_long'),
    () => instagramProfileUrl('https://www.instagram.com/p/abc123/'),
    () => instagramProfileUrl('..invalid'),
  ].map((fn) => {
    try {
      fn()
      return false
    } catch {
      return true
    }
  })
  assert({
    given: 'reserved paths, post links, and invalid handles',
    should: 'reject them before starting a browser import',
    actual: rejected,
    expected: [true, true, true, true, true],
  })
})

test('LinkedIn jobs adapt cleanly to SocialImport without changing lib/linkedin', () => {
  const adapted = socialImportFromLinkedIn({
    id: '11111111-1111-4111-8111-111111111111',
    url: 'https://www.linkedin.com/in/jane-doe/',
    status: 'complete',
    stage: 'Ready',
    draft: {
      url: 'https://www.linkedin.com/in/jane-doe/',
      name: 'Jane Doe',
      title: 'Product Lead',
      location: 'Seattle, WA',
      about: '- Leads product.',
      current: [{ name: 'Atlas' }],
      past: [],
    },
  })
  assert({
    given: 'a completed LinkedInImport',
    should: 'preserve its draft and tag the network as linkedin',
    actual: [adapted.network, adapted.draft?.network, adapted.draft?.name, adapted.draft?.sites],
    expected: ['linkedin', 'linkedin', 'Jane Doe', ['https://www.linkedin.com/in/jane-doe/']],
  })
})
