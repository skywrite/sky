import { assert, test } from '#test'
import { groundedSocialDraft } from './extract.ts'

test('Social profile extraction keeps grounded facts and drops invented fields', () => {
  const draft = groundedSocialDraft(
    {
      network: 'x',
      url: 'https://x.com/alexmercer',
      handle: 'alexmercer',
      displayName: 'Alex Mercer',
      text: 'Alex Mercer\n@alexmercer\nStaff Engineer at Northstar Labs. Austin, TX\nContact: alex@northstar.example',
      links: ['https://alexmercer.example/'],
    },
    {
      name: { value: 'Alex Mercer', evidence: 'Alex Mercer' },
      title: { value: 'Staff Engineer', evidence: 'Staff Engineer at Northstar Labs.' },
      location: { value: 'Austin, TX', evidence: 'Austin, TX' },
      email: { value: 'alex@northstar.example', evidence: 'Contact: alex@northstar.example' },
      notes: [
        { value: 'Builds distributed systems at Northstar Labs.', evidence: 'Staff Engineer at Northstar Labs.' },
        { value: 'Invented hobby not in bio.', evidence: 'Loves sailing in Maine' },
      ],
      organizations: [
        { name: 'Northstar Labs', evidence: 'Staff Engineer at Northstar Labs.' },
        { name: 'Hallucinated Corp', evidence: 'CEO of Hallucinated Corp' },
      ],
    },
  )

  assert({
    given: 'extracted social fields with both grounded and hallucinated items',
    should: 'keep only verbatim-supported facts, links from evidence, and handle alias',
    actual: {
      name: draft.name,
      aliases: draft.aliases,
      title: draft.title,
      location: draft.location,
      emailBusiness: draft.emailBusiness,
      current: draft.current,
      sites: draft.sites,
      about: draft.about,
    },
    expected: {
      name: 'Alex Mercer',
      aliases: ['@alexmercer'],
      title: 'Staff Engineer',
      location: 'Austin, TX',
      emailBusiness: ['alex@northstar.example'],
      current: [{ name: 'Northstar Labs' }],
      sites: ['https://x.com/alexmercer', 'https://alexmercer.example/'],
      about: '- Builds distributed systems at Northstar Labs.',
    },
  })
})
