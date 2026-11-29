import { useCallback, useEffect, useRef } from 'react'
import { availableQuestion } from '#lib/journal/availableQuestion.ts'
import type { JournalSession } from '#lib/journal/types.ts'
import { journalHref, type JournalRoute } from './journalRoutes.ts'
import { journalRequest } from './useJournal.ts'

export function useJournalCursor(
  session: JournalSession | null | undefined,
  route: JournalRoute,
  search: string,
  navigate: (to: string, replace?: boolean) => void,
  onError: (error: string) => void,
) {
  const requested = new URLSearchParams(search).get('question')
  const topic = session?.topics.find((item) => item.id === (route.topic ?? session.current))
  const preferred = requested ?? (topic?.id === session?.current ? session?.currentQuestion : undefined)
  const question = topic && availableQuestion(topic.questions, preferred)

  // Include the active topic even when reopened from the list of passed reflections.
  const steps = (session?.topics ?? []).flatMap((item) =>
    item.questions.map((q) => ({
      topic: item.id,
      question: q.id,
      available: !q.dismissed && (item.id === topic?.id || (!item.skipped && !item.coveredBy)),
    })),
  )
  const position = steps.findIndex((step) => step.topic === topic?.id && (!question || step.question === question.id))
  const previous = steps.slice(0, Math.max(0, position)).findLast((step) => step.available)
  const ahead = steps.slice(position + 1).filter((step) => step.available)
  const next = ahead[0]
  const nextTopic = ahead.find((step) => step.topic !== topic?.id)
  const last = useRef<{ href: string; write: Promise<void> } | null>(null)
  const remember = useCallback(
    (topicId: string, questionId?: string) => {
      const href = journalHref(route.day, topicId, questionId)
      if (last.current?.href === href) return last.current.write
      // Browser history can move again before the previous selection reaches the server.
      const prior = last.current?.write ?? Promise.resolve()
      const write = prior
        .catch(() => {})
        .then(async () => {
          await journalRequest(`${route.day}/topics/${topicId}`, { action: 'select', question: questionId })
        })
        .catch((cause) => {
          if (last.current?.write === write) last.current = null
          throw cause
        })
      last.current = { href, write }
      return write
    },
    [route.day],
  )
  useEffect(() => {
    if (!topic) return
    if (!route.topic || requested !== (question?.id ?? null)) {
      navigate(journalHref(route.day, topic.id, question?.id), true)
      return
    }
    let active = true
    void remember(topic.id, question?.id).catch((cause) => {
      if (active) onError(cause instanceof Error ? cause.message : 'Could not remember this question.')
    })
    return () => {
      active = false
    }
  }, [route.day, route.topic, requested, topic?.id, question?.id, remember])
  const select = async (topicId: string, questionId?: string) => {
    await remember(topicId, questionId)
    navigate(journalHref(route.day, topicId, questionId))
  }
  return { topic, question, previous, next, nextTopic, remember, select }
}
