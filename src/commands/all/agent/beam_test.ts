import { assert, test } from '#test'
import { beamDirection } from './beam.ts'

test('Beam requires a single explicit action', () => {
  const args = { _: ['agent/beam', 'atlas'] }
  assert({
    given: 'local transfers, a return, recovery, unsupported providers and ambiguous flags',
    should: 'never default to moving a VM on an unknown, duplicate or conflicting option',
    actual: [
      { to: 'local' },
      { back: true },
      { recover: true },
      {},
      { to: 'cloud' },
      { back: true, to: 'local' },
      { back: true, recover: true },
      { to: ['local', 'local'] },
      { recover: 'yes' },
      { back: true, force: true },
    ].map((flags) => beamDirection({ ...args, ...flags }) ?? null),
    expected: ['local', 'back', 'recover', null, null, null, null, null, null, null],
  })
})
