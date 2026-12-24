import { assert, test } from '#test'
import { needHref, needsYouRouteOf } from './routes.ts'

test('needsYouRouteOf()', () => {
  const id = 'message:Slack:thread:https://acme.example.com:C1:17.5'
  const cases: [string, string, ReturnType<typeof needsYouRouteOf>][] = [
    ['the page', '/needs-you', { open: null }],
    ['the page with a slash at its end', '/needs-you/', { open: null }],
    ['one thing’s own address', needHref(id), { open: id }],
    ['a mangled address', '/needs-you/%E0%A4', { open: null }],
    ['a page whose name only starts the same', '/needs-you-not', null],
    ['another page', '/future', null],
  ]
  for (const [given, path, expected] of cases)
    assert({ given, should: 'say what is open', actual: needsYouRouteOf(path), expected })
})
