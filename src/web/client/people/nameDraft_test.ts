import { promotePreferredName } from '#shared/models/Person/names.ts'
import { assert, test } from '#test'
import { blankProfile } from '../../../service/handler/people/types.ts'
import { blankDraft, draftFromProfile, draftToProfileFields, mergeImportedNames } from './nameDraft.ts'

test('draftFromProfile and draftToProfileFields preserve [preferred, legal, ...others] order', () => {
  const person = {
    ...blankProfile('person'),
    name: 'Matt Bell',
    aliases: ['Matthew James Bell', 'MB', 'Dr Bell'],
  }
  const draft = draftFromProfile(person)
  assert({
    given: 'a person profile with preferred, legal, and other names',
    should: 'populate Preferred name, Legal name, and Also known as separately and save in the same order',
    actual: {
      draft: { name: draft.name, legalName: draft.legalName, aliases: draft.aliases },
      saved: draftToProfileFields(draft),
    },
    expected: {
      draft: { name: 'Matt Bell', legalName: 'Matthew James Bell', aliases: ['MB', 'Dr Bell'] },
      saved: person,
    },
  })

  const noLegal = {
    ...blankProfile('person'),
    name: 'Ann Bell',
    aliases: ['AB', 'Dr Ann Bell'],
  }
  const noLegalDraft = draftFromProfile(noLegal)
  assert({
    given: 'a person whose second name is not a legal name',
    should: 'leave Legal name blank and keep all other names in Also known as',
    actual: { name: noLegalDraft.name, legalName: noLegalDraft.legalName, aliases: noLegalDraft.aliases },
    expected: { name: 'Ann Bell', legalName: '', aliases: ['AB', 'Dr Ann Bell'] },
  })

  const edited = {
    ...noLegalDraft,
    legalName: 'Ann Marie Bell',
  }
  assert({
    given: 'adding a legal name in the editor when other aliases already exist',
    should: 'save the legal name in slot 1 ahead of the other aliases',
    actual: draftToProfileFields(edited).aliases,
    expected: ['Ann Marie Bell', 'AB', 'Dr Ann Bell'],
  })
})

test('editor make-preferred promotion keeps the legal name second when saved', () => {
  const draft = draftFromProfile({
    ...blankProfile('person'),
    name: 'Matt Bell',
    aliases: ['Matthew James Bell', 'MB'],
  })
  const promoted = promotePreferredName({ preferred: draft.name, legal: draft.legalName, others: draft.aliases }, 'MB')
  const saved = draftToProfileFields({
    ...draft,
    name: promoted.preferred,
    legalName: promoted.legal ?? '',
    aliases: promoted.others,
  })
  assert({
    given: 'making an alias preferred in the editor',
    should: 'save [preferred, legal, ...others] with the legal name still second',
    actual: [saved.name, ...saved.aliases],
    expected: ['MB', 'Matthew James Bell', 'Matt Bell'],
  })
})

test('mergeImportedNames splits imported legal names and preserves existing organization aliases', () => {
  const merged = mergeImportedNames(blankDraft('person'), {
    name: 'Matt Bell',
    aliases: ['Matthew James Bell', 'MB'],
  })
  const org = draftFromProfile({ ...blankProfile('org'), name: 'Atlas', aliases: ['Atlas Labs'] })
  assert({
    given: 'an imported person with a legal name and an organization with aliases',
    should: 'split the imported person names and leave organization aliases untouched',
    actual: {
      merged,
      org: { name: org.name, legalName: org.legalName, aliases: org.aliases },
      orgSaved: draftToProfileFields(org).aliases,
    },
    expected: {
      merged: { name: 'Matt Bell', legalName: 'Matthew James Bell', aliases: ['MB'] },
      org: { name: 'Atlas', legalName: '', aliases: ['Atlas Labs'] },
      orgSaved: ['Atlas Labs'],
    },
  })
})

test('draftFromProfile and draftToProfileFields strip read-only ProfileDetail fields', () => {
  const detail = {
    ...blankProfile('person'),
    name: 'Matt Bell',
    aliases: ['Matthew James Bell'],
    current: [{ name: 'Atlas', id: 'orgs/Atlas.md', slug: 'atlas' }],
    id: 'people/2026/ma/Matt-Bell.md',
    revision: '0'.repeat(64),
    html: '<p>' + 'x'.repeat(400_000) + '</p>',
    activity: [{ path: 'time/2026/W01/01-01/note.md', label: 'Note', via: 'rel' }],
    people: [],
    cards: [],
    spellings: [],
    slug: 'matt-bell',
    score: 100,
    locationLabel: '',
    locationRef: '',
  }
  const draft = draftFromProfile(detail)
  const payload = draftToProfileFields(draft)
  assert({
    given: 'a full ProfileDetail with large read-only html and activity lists',
    should: 'keep only editable profile fields so the save payload stays tiny',
    actual: {
      hasHtml: 'html' in draft || 'html' in payload,
      hasActivity: 'activity' in draft || 'activity' in payload,
      hasSlugOnOrg: 'slug' in (payload.current[0] ?? {}),
      sizeUnder1KB: JSON.stringify(payload).length < 1024,
    },
    expected: { hasHtml: false, hasActivity: false, hasSlugOnOrg: false, sizeUnder1KB: true },
  })
})
