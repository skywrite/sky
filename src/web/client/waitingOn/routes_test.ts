import { assert, test } from '#test'
import { waitingHref, waitingOnRouteOf } from './routes.ts'

test('waitingOnRouteOf()', () => {
  const id = '2026-01-07_0915_Jane-Doe-the-signed-NDA'
  const cases: [string, string, ReturnType<typeof waitingOnRouteOf>][] = [
    ['the page', '/waiting-on', { open: null }],
    ['the page with a slash at its end', '/waiting-on/', { open: null }],
    ['one thing’s own address', waitingHref(id), { open: id }],
    ['a mangled address', '/waiting-on/%E0%A4', { open: null }],
    ['a page whose name only starts the same', '/waiting-ones', null],
    ['another page', '/needs-you', null],
  ]
  for (const [given, path, expected] of cases)
    assert({ given, should: 'say what is open', actual: waitingOnRouteOf(path), expected })
})
