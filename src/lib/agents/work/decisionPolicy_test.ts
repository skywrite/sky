import { assert, test } from '#test'
import { DecisionPolicySchema } from './decisionPolicy.ts'

test('policy validation rejects ambiguous option identities and money without a currency', () => {
  const duplicate = DecisionPolicySchema.safeParse({
    options: [
      { id: 'a', label: 'First' },
      { id: 'a', label: 'Second' },
    ],
  })
  const money = DecisionPolicySchema.safeParse({ maxAmount: 1000 })
  assert({
    given: 'an ambiguous or incomplete policy',
    should: 'reject it before any model evaluation',
    actual: [duplicate.success, money.success],
    expected: [false, false],
  })
})
