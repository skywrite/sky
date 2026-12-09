import { assert, test } from '#test'
import { openedFromAfar } from './register.ts'

test('only a page opened from another device keeps the app for when the Mac is out of reach', () => {
  assert({
    given: 'the names a browser on the Mac itself uses',
    should: 'not count as opened from afar',
    actual: ['localhost', '127.0.0.1', '[::1]'].map(openedFromAfar),
    expected: [false, false, false],
  })

  assert({
    given: 'the Mac’s name on the owner’s private network, as a phone opens it',
    should: 'count as opened from afar',
    actual: openedFromAfar('mac.example.ts.net'),
    expected: true,
  })
})
