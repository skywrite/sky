import { assert, test } from '#test'
import { ensureVirtualDisplay, findFreeDisplayNumber, resolveBrowserHeadless } from './xvfb.ts'

test('findFreeDisplayNumber skips locked X11 displays and resolves virtual framebuffer launch mode', async () => {
  const taken = new Set(['/tmp/.X99-lock', '/tmp/.X11-unix/X100'])
  const free = await findFreeDisplayNumber(99, async (p) => taken.has(p))
  const macNoop = await ensureVirtualDisplay({ platform: 'darwin', currentDisplay: undefined })
  await macNoop.close()

  assert({
    given: 'occupied :99 and :100 X11 slots and Linux vs macOS headless resolution',
    should: 'pick :101, run headed on Linux when Xvfb display is present, and fall back to headless without display',
    actual: [
      free,
      resolveBrowserHeadless(true, ':99', 'linux'),
      resolveBrowserHeadless(false, undefined, 'linux'),
      resolveBrowserHeadless(true, undefined, 'darwin'),
      resolveBrowserHeadless(false, undefined, 'darwin'),
      macNoop.managed,
    ],
    expected: [101, false, true, true, false, false],
  })
})
