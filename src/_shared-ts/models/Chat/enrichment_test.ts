import { taskProfile } from '#shared/ai/models.ts'
import type { SkyConfig } from '#shared/config/types.ts'
import { assert, test } from '#test'
import {
  applyManualRel,
  applyManualTags,
  createEnrichmentState,
  mergeLiveEnrichment,
  readChatEnrichment,
  reconcileFinalEnrichment,
} from './enrichment.ts'

test('chat enrichment tasks follow their default roles, respect pins, and restore defaults on reset', () => {
  const config: SkyConfig['ai'] = {
    models: { strong: '', fast: '', transcription: '' },
    roles: { balanced: 'default-sonnet-5.6', reasoning: 'default-opus-5.6', fast: 'default-haiku-5.5' },
    profiles: { local: { provider: 'ollama', model: 'atlas-local' } },
  }
  const current = () => [taskProfile('chat-enrichment', config), taskProfile('chat-enrichment-final', config)]
  const initial = current()
  config.taskAssignments = {
    'chat-enrichment': { kind: 'role', value: 'fast' },
    'chat-enrichment-final': { kind: 'preset', value: 'local' },
  }
  const overridden = current()
  config.taskAssignments = {}
  assert({
    given: 'default assignments, task overrides, then reset',
    should: 'default live enrichment to Balanced and final reconciliation to Reasoning, then honor pin and reset',
    actual: [initial, overridden, current()],
    expected: [
      ['default-sonnet-5.6', 'default-opus-5.6'],
      ['default-haiku-5.5', 'local'],
      ['default-sonnet-5.6', 'default-opus-5.6'],
    ],
  })
})

test('mergeLiveEnrichment adds progressively and respects explicit removals', () => {
  let state = createEnrichmentState()
  state = mergeLiveEnrichment(state, {
    tags: ['product/launch', 'engineering/noise'],
    rel: ['projects/Atlas', 'Jane Doe'],
    factualRel: ['2026-01-26/actions/meetings/14-00_Atlas_Review'],
    turn: 1,
  })
  // User removes a noisy live tag and a link, and adds their own custom tag and link.
  state = applyManualTags(state, ['product/launch', 'custom/priority'])
  state = applyManualRel(state, [
    'projects/Atlas',
    '2026-01-26/actions/meetings/14-00_Atlas_Review',
    'projects/Widget-V2',
  ])
  // Turn 2 enrichment proposes the removed items again alongside brand-new ones.
  state = mergeLiveEnrichment(state, {
    tags: ['engineering/noise', 'release-management'],
    rel: ['Jane Doe', 'Sam Rivera'],
    turn: 2,
  })

  assert({
    given: 'manual additions and removals followed by another live enrichment turn',
    should: 'keep manual additions, add new items, and never re-add removed items',
    actual: {
      tags: state.tags,
      rel: state.rel,
      manualTags: state.manualTags,
      removedTags: state.removedTags,
      manualRel: state.manualRel,
      removedRel: state.removedRel,
      enrichedTurn: state.enrichedTurn,
    },
    expected: {
      tags: ['product/launch', 'custom/priority', 'release-management'],
      rel: ['projects/Atlas', 'projects/Widget-V2', 'Sam Rivera', '2026-01-26/actions/meetings/14-00_Atlas_Review'],
      manualTags: ['custom/priority'],
      removedTags: ['engineering/noise'],
      manualRel: ['projects/Widget-V2'],
      removedRel: ['Jane Doe'],
      enrichedTurn: 2,
    },
  })
})

test('reconcileFinalEnrichment reconciles untouched live picks while preserving manual additions and removals', () => {
  let state = createEnrichmentState()
  // Turn 1 live (lighter model) picks a weak tag & link alongside a real one.
  state = mergeLiveEnrichment(state, {
    tags: ['product/launch', 'weak-live-tag'],
    rel: ['projects/Atlas', 'Weak Match'],
    turn: 1,
  })
  // User manually adds one tag + one link, and explicitly removes one live pick.
  state = applyManualTags(state, ['product/launch', 'weak-live-tag', 'board-prep'])
  state = applyManualRel(state, ['projects/Atlas', 'Weak Match', 'orgs/Northwind-Labs'])
  state = applyManualTags(state, ['weak-live-tag', 'board-prep']) // user removed product/launch
  state = applyManualRel(state, ['Weak Match', 'orgs/Northwind-Labs']) // user removed projects/Atlas

  // Reasoning final pass returns the refined set (including items the user removed,
  // excluding the weak live picks, and unaware of user's manual additions).
  const final = reconcileFinalEnrichment(state, {
    tags: ['product/launch', 'release-management'],
    rel: ['projects/Atlas', 'Sam Rivera'],
    factualRel: ['2026-01-26/actions/meetings/14-00_Atlas_Review'],
  })

  assert({
    given: 'a reasoning final pass after live enrichment and manual edits',
    should:
      'drop untouched weak live picks, keep every manual addition and factual link, honor every removal, and order entities first',
    actual: final,
    expected: {
      tags: ['board-prep', 'release-management'],
      rel: ['orgs/Northwind-Labs', 'Sam Rivera', '2026-01-26/actions/meetings/14-00_Atlas_Review'],
    },
  })
})

test('reconcileFinalEnrichment keeps live picks when the final pass abstains', () => {
  let state = createEnrichmentState()
  state = mergeLiveEnrichment(state, {
    tags: ['product/launch'],
    rel: ['projects/Atlas'],
    turn: 1,
  })
  state = applyManualTags(state, ['product/launch', 'custom'])

  const final = reconcileFinalEnrichment(state, {
    tags: undefined,
    rel: undefined,
    factualRel: ['2026-01-26/actions/meetings/14-00_Atlas_Review'],
  })

  assert({
    given: 'the reasoning final pass failed or abstained',
    should: 'fall back to preserving live progressive picks and manual additions',
    actual: final,
    expected: {
      tags: ['product/launch', 'custom'],
      rel: ['projects/Atlas', '2026-01-26/actions/meetings/14-00_Atlas_Review'],
    },
  })
})

test('reconcileFinalEnrichment preserves resumed file tags/rel unless explicitly removed', () => {
  let state = createEnrichmentState({
    tags: ['saved-tag', 'to-remove'],
    rel: ['projects/Atlas', 'Jane Doe'],
  })
  state = applyManualTags(state, ['saved-tag'])
  state = applyManualRel(state, ['projects/Atlas'])
  state = mergeLiveEnrichment(state, {
    tags: ['live-tangent'],
    rel: ['Sam Rivera'],
    turn: 2,
  })

  const final = reconcileFinalEnrichment(state, {
    tags: ['release-management'],
    rel: ['orgs/Northwind-Labs'],
  })

  assert({
    given: 'a resumed chat with existing saved metadata, one removal, live picks, and a final pass',
    should: 'preserve remaining saved baseline items, drop removed items, and reconcile live picks',
    actual: final,
    expected: {
      tags: ['saved-tag', 'release-management'],
      rel: ['projects/Atlas', 'orgs/Northwind-Labs'],
    },
  })
})

test('readChatEnrichment round-trips serialized enrichment state cleanly', () => {
  const original = applyManualTags(
    mergeLiveEnrichment(createEnrichmentState({ tags: ['alpha'], rel: ['projects/Atlas'] }), {
      tags: ['beta'],
      rel: ['Jane Doe'],
      turn: 3,
    }),
    ['alpha', 'beta', 'gamma'],
  )
  const parsed = readChatEnrichment(JSON.parse(JSON.stringify(original)))
  assert({
    given: 'a JSON round-tripped ChatEnrichmentState',
    should: 'restore all fields intact',
    actual: parsed,
    expected: original,
  })
})
