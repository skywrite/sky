import * as path from 'node:path'
import createQuestions from '#shared/models/Journal/createQuestions.ts'
import type { Question } from '#shared/models/Journal/type.d.ts'
import { PlainDate } from '#universal/dates/nbdt/mod.ts'

const flatten = (questions: Question[]): string[] => questions.flatMap((q) => [q[2], ...flatten(q[3] ?? [])])

const feelings = [
  'What feeling is closest to the surface today?',
  'How would you describe what you’re feeling right now?',
  'Which feeling has stayed with you today?',
  'How are you feeling as you pause here?',
  'What words fit the way you’re feeling today?',
  'Which feeling stands out to you right now?',
  'What are you noticing about how you’re feeling?',
]

export async function journalStaples(notebookDir: string, day: string) {
  const date = new PlainDate(day)
  const feeling = feelings[date.dayOfWeek % feelings.length]
  const defaults = { Mood: feeling, Health: 'How is your body feeling today? What has helped or drained your energy?' }
  return Promise.all(
    Object.entries(defaults).map(async ([title, fallback]) => {
      const questions = flatten(
        await createQuestions(title, date, Math.random, path.join(notebookDir, 'journal/questions')),
      )
      // Vary a general feelings opener, preserving any more specific question or trailing instructions.
      if (title === 'Mood' && questions.length)
        questions[0] = questions[0].replace(
          /^(?:how are you feeling|how do you feel)(?: (?:today|right now|at the moment))?\?(?=\s|$)/i,
          feeling,
        )
      return { title, questions: questions.length ? questions : [fallback] }
    }),
  )
}
