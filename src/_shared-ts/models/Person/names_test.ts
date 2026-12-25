import { assert, test } from '#test'
import {
  formalFirstNameWarning,
  isLegalName,
  joinPersonNames,
  promotePreferredName,
  reorderPreferredName,
  splitPersonNames,
} from './names.ts'

test('isLegalName / splitPersonNames - distinguishes legal names from nicknames, spellings, titles, and initials', () => {
  assert({
    given: 'Matt Bell followed by Matthew James Bell',
    should: 'recognize Matthew James Bell as the legal name',
    actual: splitPersonNames(['Matt Bell', 'Matthew James Bell']),
    expected: { preferred: 'Matt Bell', legal: 'Matthew James Bell', others: [] },
  })

  assert({
    given: 'Ann Bell followed by initials AB',
    should: 'not treat single-word initials as a legal name',
    actual: splitPersonNames(['Ann Bell', 'AB']),
    expected: { preferred: 'Ann Bell', others: ['AB'] },
  })

  assert({
    given: 'José Ruiz followed by unaccented Jose Ruiz',
    should: 'not treat an accent variant as a legal name',
    actual: splitPersonNames(['José Ruiz', 'Jose Ruiz']),
    expected: { preferred: 'José Ruiz', others: ['Jose Ruiz'] },
  })

  assert({
    given: 'Ann Bell followed by a titled form',
    should: 'not treat Dr/Mr/Mrs/Ms forms as legal names',
    actual: [
      splitPersonNames(['Ann Bell', 'Dr Ann Bell']),
      isLegalName('Dr. Ann Bell', 'Ann Bell'),
      isLegalName('Mr. Matt Bell', 'Matt Bell'),
      isLegalName('Mrs Ann Bell', 'Ann Bell'),
      isLegalName('Ms. Ann Bell', 'Ann Bell'),
      isLegalName('Drew Bell', 'Ann Bell'),
    ],
    expected: [{ preferred: 'Ann Bell', others: ['Dr Ann Bell'] }, false, false, false, false, true],
  })

  assert({
    given: 'Ann Bell followed by trailing initial Ann B or Ann B.',
    should: 'not treat names ending in a single initial as legal names',
    actual: [
      splitPersonNames(['Ann Bell', 'Ann B']),
      isLegalName('Ann B.', 'Ann Bell'),
      isLegalName('Ann B', 'Al B'),
      isLegalName('Matthew J. Bell', 'Matt Bell'),
    ],
    expected: [{ preferred: 'Ann Bell', others: ['Ann B'] }, false, false, true],
  })

  assert({
    given: 'punctuation variants, equal-length legal names, shorter nicknames, and extra aliases',
    should: 'apply every rule positionally to slot 1 only',
    actual: [
      isLegalName('Matt OBrien', "Matt O'Brien"),
      isLegalName('Jean Luc Picard', 'Jean-Luc Picard'),
      isLegalName('John Bell', 'Jack Bell'),
      isLegalName('Liz Bell', 'Elizabeth Bell'),
      splitPersonNames(['Matt Bell', 'Matthew James Bell', 'MB', 'Dr Bell']),
      splitPersonNames(['Matt Bell', 'MB', 'Matthew James Bell']),
    ],
    expected: [
      false,
      false,
      true,
      false,
      { preferred: 'Matt Bell', legal: 'Matthew James Bell', others: ['MB', 'Dr Bell'] },
      { preferred: 'Matt Bell', others: ['MB', 'Matthew James Bell'] },
    ],
  })
})

test('joinPersonNames - writes [preferred, legal, ...others] and keeps distinct accent spellings', () => {
  assert({
    given: 'preferred, legal, and other names with duplicates and blanks',
    should: 'preserve exact order and dedupe case-insensitively without dropping accent variants',
    actual: [
      joinPersonNames({ preferred: 'Matt Bell', legal: 'Matthew James Bell', others: ['MB', 'matthew james bell'] }),
      joinPersonNames({ preferred: 'Matt Bell', legal: '', others: ['MB', 'matt bell'] }),
      joinPersonNames({ preferred: 'José Ruiz', legal: '', others: ['Jose Ruiz'] }),
    ],
    expected: [
      ['Matt Bell', 'Matthew James Bell', 'MB'],
      ['Matt Bell', 'MB'],
      ['José Ruiz', 'Jose Ruiz'],
    ],
  })
})

test('promotePreferredName / reorderPreferredName - keeps the legal name second when promoting another name', () => {
  assert({
    given: 'a profile with preferred, legal, and nickname when a new or existing nickname becomes preferred',
    should: 'keep the legal name in slot 1 and move the old preferred into others',
    actual: [
      reorderPreferredName(['Matt Bell', 'Matthew James Bell', 'MB'], 'Matty'),
      reorderPreferredName(['Matt Bell', 'Matthew James Bell', 'MB'], 'MB'),
      promotePreferredName({ preferred: 'Matt Bell', legal: 'Matthew James Bell', others: ['MB'] }, 'Matty'),
    ],
    expected: [
      ['Matty', 'Matthew James Bell', 'Matt Bell', 'MB'],
      ['MB', 'Matthew James Bell', 'Matt Bell'],
      { preferred: 'Matty', legal: 'Matthew James Bell', others: ['Matt Bell', 'MB'] },
    ],
  })

  assert({
    given: 'a profile with a formal first name and a shorter alias when the shorter alias becomes preferred',
    should: 'move the formal name into the legal slot',
    actual: [
      reorderPreferredName(['Matthew James Bell', 'MB'], 'Matt Bell'),
      promotePreferredName({ preferred: 'Matthew James Bell', others: ['Matt Bell', 'MB'] }, 'Matt Bell'),
    ],
    expected: [
      ['Matt Bell', 'Matthew James Bell', 'MB'],
      { preferred: 'Matt Bell', legal: 'Matthew James Bell', others: ['MB'] },
    ],
  })

  assert({
    given: 'promoting the legal name itself to preferred',
    should: 'clear the legal slot and move the old preferred name into others',
    actual: [
      reorderPreferredName(['Matt Bell', 'Matthew James Bell', 'MB'], 'matthew james bell'),
      promotePreferredName(
        { preferred: 'Matt Bell', legal: 'Matthew James Bell', others: ['MB'] },
        'Matthew James Bell',
      ),
    ],
    expected: [
      ['Matthew James Bell', 'Matt Bell', 'MB'],
      { preferred: 'Matthew James Bell', others: ['Matt Bell', 'MB'] },
    ],
  })
})

test('formalFirstNameWarning - flags formal-before-informal order without false positives', () => {
  assert({
    given: 'formal names listed before informal full names',
    should: 'suggest promoting the shorter full name',
    actual: [
      formalFirstNameWarning(['Matthew Bell', 'Matt Bell']),
      formalFirstNameWarning(['Matthew James Bell', 'MB', 'Matt Bell']),
      formalFirstNameWarning(['William Bell', 'Bill Bell']),
    ],
    expected: [
      { current: 'Matthew Bell', suggested: 'Matt Bell' },
      { current: 'Matthew James Bell', suggested: 'Matt Bell' },
      { current: 'William Bell', suggested: 'Bill Bell' },
    ],
  })

  assert({
    given: 'properly ordered names, nicknames, initials, titles, accent variants, or different surnames',
    should: 'return no warning',
    actual: [
      formalFirstNameWarning(['Matt Bell', 'Matthew James Bell']),
      formalFirstNameWarning(['Matt Bell', 'Matthew James Bell', 'Mat Bell']),
      formalFirstNameWarning(['Matthew Bell', 'Matt']),
      formalFirstNameWarning(['Matthew Bell', 'MB']),
      formalFirstNameWarning(['Matthew Bell', 'Matt B']),
      formalFirstNameWarning(['Matthew Bell', 'M. Bell']),
      formalFirstNameWarning(['Matthew Bell', 'Dr Matt Bell']),
      formalFirstNameWarning(['José Ruiz', 'Jose Ruiz']),
      formalFirstNameWarning(['Jane Smith-Bell', 'Jane Bell']),
    ],
    expected: [undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined],
  })
})
