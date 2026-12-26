import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { assert, test } from '#test'
import { installIdentity } from './guestIdentity.ts'
import { workPolicy } from './managedGuest.ts'
import { migrateBuiltBrief, storedWorkPolicy } from './policyMigration.ts'
import { defaultWorkPolicy, WorkPolicy } from './workPolicy.ts'

const first = 'Suggest new work within this role. Wait for my go-ahead.'
const check = 'Confirm the approach with me before drafting.'
const review = 'Bring me the result for final review.'
const onRequest = 'Wait for an explicit request. Follow through on accepted work and ask if blocked.'
const orders = 'Use automatic checkout only for authorized purchases within my Money rules.'
const tools = 'Use granted tools to carry out assigned work. Follow my approval rules for each action.'
const owner = 'Review our catalog.\n\n### How to work\n\nWait for my go-ahead. Only I can approve orders.'
const block = (initiative: string, approvals: string[]) =>
  [owner, '### Initiative', initiative, '### Approvals', ...approvals].join('\n\n')

test('Only exact generated sections migrate. Instructions cannot authorize spending.', () => {
  const original = block(first, [review])
  const tail = '\n\n## Success criteria\n\nReport all items.\n'
  const converted = migrateBuiltBrief((original + tail).replaceAll('\n', '\r\n'))
  const explicit = migrateBuiltBrief(block(first, [check]))
  const strict = migrateBuiltBrief(block(onRequest, [tools, check, orders, review]))
  assert({
    given: 'the old builder, explicit owner choices and hand edits',
    should: 'remove the obsolete default, retain owner text and import only the scheduling and review choices',
    actual: [
      converted?.policy,
      converted?.text,
      converted?.generatedHold,
      explicit?.policy.checkFirst,
      explicit?.generatedHold,
      strict?.policy,
      migrateBuiltBrief(owner),
      migrateBuiltBrief(original + '\nAsk me even for samples.'),
      migrateBuiltBrief(original + '\n\n' + original),
      migrateBuiltBrief(converted!.text),
    ],
    expected: [
      defaultWorkPolicy,
      (owner + tail).replaceAll('\n', '\r\n'),
      true,
      true,
      false,
      { ...defaultWorkPolicy, initiative: false, checkFirst: true, autoComplete: false },
      undefined,
      undefined,
      undefined,
      undefined,
    ],
  })
})

test('A migrated guest keeps explicit decisions through an older host restart', async () => {
  const root = await mkdtemp(join(tmpdir(), 'sky-agent-config-'))
  try {
    const file = join(root, 'config.jsonc')
    const identity = { name: 'Atlas', role: 'Research' }
    const legacy = {
      ...defaultWorkPolicy,
      version: 1,
      autonomous: false,
      initiative: false,
      autoComplete: false,
      checkFirst: true,
      automaticCheckout: true,
      monitorFolders: false,
    }
    await writeFile(file, JSON.stringify({ agent: { ...identity, workPolicy: legacy } }))
    await installIdentity(identity, file)
    const migrated = workPolicy(file)
    await installIdentity(identity, file)
    assert({
      given: 'an ineffective checkout flag and an identity refresh without settings',
      should: 'preserve reviews, never turn on checkout, and reject the old switch in new settings',
      actual: [
        migrated,
        workPolicy(file),
        WorkPolicy.safeParse(legacy).success,
        WorkPolicy.safeParse({ ...defaultWorkPolicy, autonomous: true }).success,
        storedWorkPolicy.parse({ ...legacy, autonomous: true }).automaticCheckout,
      ],
      expected: [
        { ...defaultWorkPolicy, initiative: false, checkFirst: true, autoComplete: false, monitorFolders: false },
        migrated,
        false,
        false,
        true,
      ],
    })
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
