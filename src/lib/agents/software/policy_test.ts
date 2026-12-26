import { assert, test } from '#test'
import { requestPackages } from './client.ts'
import { due, installRequest, parseInventory, parsePlan, reviewReason, softwareCommand } from './policy.ts'
import { entry } from './state.ts'

test('Package request errors identify the bad field without reflecting the input', async () => {
  const result = await requestPackages({ packages: ['/invalid'] })
  assert({
    given: 'an invalid package name',
    should: 'identify a non-retryable input error before opening the host connection',
    actual: [
      result.status,
      result.diagnostic?.rule,
      result.diagnostic?.field,
      result.diagnostic?.retryable,
      JSON.stringify(result).includes('/invalid'),
    ],
    expected: ['denied', 'invalid_request', 'packages', false, false],
  })
})

test('The guest can select only bounded lists of exact Ubuntu names', () => {
  const valid = (...packages: string[]) => installRequest.safeParse({ packages }).success
  const unsafe = [
    '',
    '-y',
    '--allow-unauthenticated',
    '-oDir::Etc::sourcelist=anything',
    'jq-',
    'jq=1',
    'jq:arm64',
    '../local.deb',
    'https://example.org/example.deb',
    'jq; id',
    'jq\nid',
    'jq *',
    '?installed',
    '^jq$',
    'a'.repeat(129),
  ]
  assert({
    given: 'Ubuntu names, nested command fields, patterns, removals, paths, options and excessive requests',
    should: 'expose no command, target machine, package source or permission fields',
    actual: [
      valid('ffmpeg', 'jq', 'g++', 'python3.12', 'libx11-6'),
      unsafe.filter((p) => valid(p)),
      valid(),
      valid(...Array<string>(33).fill('jq')),
      installRequest.safeParse({ packages: ['jq'], command: 'id' }).success,
      installRequest.safeParse({ packages: ['jq'], registration: 'other' }).success,
      softwareCommand.safeParse({ registration: 'atlas', action: 'approve', id: 'stale', packages: ['jq'] }).success,
    ],
    expected: [true, [], false, false, false, false, false],
  })
})

test('Package policy examines dependencies and distinguishes maintenance from privilege changes', () => {
  const media = parsePlan('ffmpeg - 7:6.1.1-3ubuntu5\nlibjq1 - 1.7-1ubuntu1\n')
  const daemon = parsePlan('openssh-server - 1:9.6p1-3ubuntu13.1\n')
  const patch = parsePlan('dpkg 1.2 1.3\n')
  const invalid = ['jq - 1\njq - 2', 'Remv jq [1]', 'unknown', 'jq - 1 other']
  assert({
    given: 'ordinary tools, a sensitive dependency and a routine security patch',
    should: 'allow Ubuntu tools by default, surface the full protected dependency and reject unexpected plans',
    actual: [
      reviewReason('install', media, 'automatic'),
      !!reviewReason('install', media, 'ask'),
      reviewReason('install', [...media, ...daemon], 'automatic')?.includes('openssh-server'),
      !!reviewReason('weekly', daemon, 'automatic'),
      reviewReason('security', patch, 'automatic'),
      !!reviewReason('install', patch, 'automatic'),
      invalid.filter((line) => {
        try {
          parsePlan(line)
          return true
        } catch {
          return false
        }
      }),
      parseInventory('6.18.1\n900000\njq 1.7-1\n').installed,
    ],
    expected: [undefined, true, true, true, undefined, true, [], [{ name: 'jq', version: '1.7-1' }]],
  })
})

test('Maintenance catches up once, honors opt-out and backs off after failure', () => {
  const day = 86400000
  const now = 10 * day
  const settings = { install: 'off' as const, maintenance: true }
  const current = { settings, history: [], weekly: now - day, daily: now }
  const failed = { ...entry('security', []), at: now - 1000 }
  assert({
    given: 'a new guest, a recently checked guest, downtime and an interrupted update',
    should: 'schedule security every day and full upgrades weekly even when installs are off',
    actual: [
      due({ settings, history: [] }, now),
      due(current, now),
      due(current, now + day),
      due(current, now + 6 * day),
      due({ ...current, settings: { ...settings, maintenance: false } }, now + 8 * day),
      due({ settings, weekly: now - day, history: [failed] }, now),
      due({ settings, weekly: now - day, history: [failed] }, now + 3600000),
      due({ settings, history: [{ ...entry('weekly', []), status: 'review' }] }, now),
    ],
    expected: ['weekly', undefined, 'security', 'weekly', undefined, undefined, 'security', 'security'],
  })
})
