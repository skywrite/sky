import { assert, test } from '#test'
import { combineEmailDraft, emailDraftParts } from './email.ts'

test('emailDraftParts and combineEmailDraft round-trip email subjects cleanly', () => {
  const original = 'Subject: Atlas API review\n\nHi Maya,\n\nDoes Tuesday at 2pm work?'
  assert({
    given: 'an email draft with a leading Subject line',
    should: 'split subject and body and recombine them identically',
    actual: [emailDraftParts(original), combineEmailDraft('Atlas API review', 'Hi Maya,\n\nDoes Tuesday at 2pm work?')],
    expected: [{ subject: 'Atlas API review', body: 'Hi Maya,\n\nDoes Tuesday at 2pm work?' }, original],
  })
  assert({
    given: 'a body that already has a Subject line or an empty replacement subject',
    should: 'replace the existing subject cleanly or strip it when cleared',
    actual: [combineEmailDraft('New subject\nline', original), combineEmailDraft('   ', original)],
    expected: [
      'Subject: New subject line\n\nHi Maya,\n\nDoes Tuesday at 2pm work?',
      'Hi Maya,\n\nDoes Tuesday at 2pm work?',
    ],
  })
})
