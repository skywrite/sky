import { assert, test } from '#test'
import { cleanSubject, subjectFor, titleOfFile, titleOfMade } from './naming.ts'

test('a file is titled by its name, as a person would write it', () => {
  assert({
    given: "a name with Sky's date and time, one with a date alone, one with underscores, and one of digits",
    should: 'drop the date, the dashes and the extension, and never end up empty',
    actual: [
      titleOfFile('2026-12-03_141200_Atlas-board-one-pager.pdf'),
      titleOfFile('2026-12-03_Beach-house.png'),
      titleOfFile('widget_v2__launch plan.docx'),
      titleOfFile('2026-12-03.pdf'),
    ],
    expected: ['Atlas board one pager', 'Beach house', 'Widget v2 launch plan', '2026 12 03'],
  })
  assert({
    given: 'a made thing titled with the app it is in',
    should: 'leave the app out',
    actual: [titleOfMade('Atlas board deck (Google Slides)'), titleOfMade('Atlas (draft)')],
    expected: ['Atlas board deck', 'Atlas (draft)'],
  })
})

test('a new thing goes under the subject its title names', () => {
  const subjects = ['Launch meetings', 'Travel', 'Atlas', 'Posts about bikes']
  assert({
    given: 'titles that share a word with one subject, a plural, two subjects, or none',
    should: 'pick the one subject, and none when it is not clear',
    actual: [
      subjectFor('Weekly launch notes', subjects),
      subjectFor('Travel checklist', subjects),
      subjectFor('A post worth copying', subjects),
      subjectFor('Atlas launch deck', subjects),
      subjectFor('The Launchpad', subjects),
      subjectFor('Beach house', subjects),
    ],
    expected: ['Launch meetings', 'Travel', 'Posts about bikes', '', '', ''],
  })
})

test('a subject is one short line, and New is not one', () => {
  assert({
    given: 'a subject with extra spaces, the word New, and nothing',
    should: 'tidy the first and read the others as no subject',
    actual: [cleanSubject('  Launch \n meetings '), cleanSubject(' new '), cleanSubject('   ')],
    expected: ['Launch meetings', '', ''],
  })
})
