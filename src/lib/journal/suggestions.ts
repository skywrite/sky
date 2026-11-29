import type { JournalCandidate, JournalSession, Reflection } from './types.ts'

export function isSkyReflection(topic: Reflection) {
  return topic.questions.some((question) => question.origin === 'ai')
}
export function hasSkyQuestions(session: JournalSession) {
  return session.topics.some(isSkyReflection)
}

export function distinctSuggestions(session: Pick<JournalSession, 'topics'>, candidates: JournalCandidate[]) {
  const seen = new Set(session.topics.flatMap((topic) => topic.questions.map((q) => q.text.trim().toLowerCase())))
  return candidates
    .filter((candidate) => {
      const key = candidate.question.trim().toLowerCase()
      if (!key || seen.has(key) || /^(health|mood)$/i.test(candidate.title.trim())) return false
      seen.add(key)
      return true
    })
    .slice(0, 5)
}
