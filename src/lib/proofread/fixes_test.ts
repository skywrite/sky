import { assert, test } from '#test'
import { fixesBetween } from './fixes.ts'

/** Each fix as "what is there → what goes in", and the text with every fix applied. */
function read(original: string, corrected: string) {
  const fixes = fixesBetween(original, corrected)
  let applied = original
  for (const fix of fixes.toSorted((a, b) => b.start - a.start)) {
    applied = applied.slice(0, fix.start) + fix.replacement + applied.slice(fix.end)
  }
  return { fixes: fixes.map((fix) => `${original.slice(fix.start, fix.end)} → ${fix.replacement}`), applied }
}

test('fixesBetween - each changed word is its own fix', () => {
  assert({
    given: 'a sentence the model corrected in four places, two of them next to each other',
    should: 'offer four fixes, one per word, that together give the corrected sentence',
    actual: read(
      'We need a seperate calandar because the team have not send it.',
      'We need a separate calendar because the team has not sent it.',
    ),
    expected: {
      fixes: ['seperate → separate', 'calandar → calendar', 'have → has', 'send → sent'],
      applied: 'We need a separate calendar because the team has not sent it.',
    },
  })
})

test('fixesBetween - words added, dropped, and swapped for a different number of words', () => {
  assert({
    given: 'a missing word, a doubled word, and one word that should be two',
    should: 'join an added word to the one before it, drop a word with its space, and replace the stretch whole',
    actual: {
      added: read('I going to the launch', 'I am going to the launch'),
      addedFirst: read('going to the launch today', 'I am going to the launch today'),
      dropped: read('Send the the plan today', 'Send the plan today'),
      split: read('there were alot of people', 'there were a lot of people'),
    },
    expected: {
      added: { fixes: ['I → I am'], applied: 'I am going to the launch' },
      addedFirst: { fixes: ['going → I am going'], applied: 'I am going to the launch today' },
      dropped: { fixes: ['the  → '], applied: 'Send the plan today' },
      split: { fixes: ['alot → a lot'], applied: 'there were a lot of people' },
    },
  })
})

test('fixesBetween - punctuation, spacing and apostrophe style are not fixes', () => {
  assert({
    given:
      'a corrected text that only added a comma and a full stop, one with a straight apostrophe, and one unchanged',
    should: 'offer nothing',
    actual: {
      punctuation: fixesBetween('see you tomorrow and he agrees', 'see you tomorrow, and he agrees.'),
      apostrophe: fixesBetween('I don’t know', "I don't know"),
      unchanged: fixesBetween('The plan is ready.', 'The plan is ready.'),
    },
    expected: { punctuation: [], apostrophe: [], unchanged: [] },
  })
})

test('fixesBetween - a rewrite is not a correction', () => {
  assert({
    given: 'a model that answered a short note with a different, longer sentence, and one that returned nothing',
    should: 'offer nothing, while a short sentence wrong in most of its words is still corrected',
    actual: {
      rewrite: fixesBetween(
        'ok so whats the plan',
        'Okay, so what is the plan for tomorrow? Please let me know as soon as you possibly can today.',
      ),
      empty: fixesBetween('ok so whats the plan', ''),
      mostlyWrong: read('me and him was late', 'he and I were late').fixes,
    },
    expected: { rewrite: [], empty: [], mostlyWrong: ['me → he', 'him → I', 'was → were'] },
  })
})
