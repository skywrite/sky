import { useCallback, useEffect, useRef } from 'react'
import { availableQuestion } from '#lib/journal/availableQuestion.ts'
import { isSkyReflection } from '#lib/journal/suggestions.ts'
import type { JournalSession, Reflection } from '#lib/journal/types.ts'
import { journalHref, type JournalRoute } from './journalRoutes.ts'
import { journalRequest } from './useJournal.ts'

// A reflection the owner adds while generation is running can be stored before Sky's questions.
function stageOrder(topic: Reflection) {
  if (topic.staple) return 0
  return isSkyReflection(topic) ? 1 : 2
}

export function useJournalCursor(
  session: JournalSession | null | undefined,
  route: JournalRoute,
  search: string,
  navigate: (to: string, replace?: boolean) => void,
  onError: (error: string) => void,
) {
  const query = new URLSearchParams(search)
  const requested = query.get('question')
  const requestedSky = query.get('step') === 'sky'
  const skyStep = requestedSky || (!route.topic && Boolean(session?.waitingForSky))
  const firstSky = session?.topics.find(
    (item) => !item.skipped && !item.coveredBy && isSkyReflection(item) && availableQuestion(item.questions),
  )
  const ready = skyStep ? firstSky : undefined
  const waitingForSky = skyStep && !firstSky
  const topic = ready ?? session?.topics.find((item) => item.id === (route.topic ?? session.current))
  const preferred = ready
    ? undefined
    : (requested ?? (topic?.id === session?.current ? session?.currentQuestion : undefined))
  const question = topic && availableQuestion(topic.questions, preferred)

  // Include the active topic even when reopened from the list of passed reflections.
  const ordered = (session?.topics ?? []).toSorted((a, b) => stageOrder(a) - stageOrder(b))
  const steps = ordered.flatMap((item) =>
    item.questions.map((q) => ({
      topic: item.id,
      staple: item.staple,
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
    (topicId: string, questionId?: string, wait = false) => {
      const href = journalHref(route.day, topicId, questionId, wait)
      if (last.current?.href === href) return last.current.write
      // Browser history can move again before the previous selection reaches the server.
      const prior = last.current?.write ?? Promise.resolve()
      const write = prior
        .catch(() => {})
        .then(async () => {
          await journalRequest(`${route.day}/topics/${topicId}`, {
            action: 'select',
            question: questionId,
            waitingForSky: wait,
          })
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
    if (route.topic !== topic.id || requested !== (question?.id ?? null) || requestedSky !== waitingForSky) {
      navigate(journalHref(route.day, topic.id, question?.id, waitingForSky), true)
      return
    }
    let active = true
    void remember(topic.id, question?.id, waitingForSky).catch((cause) => {
      if (active) onError(cause instanceof Error ? cause.message : 'Could not remember this question.')
    })
    return () => {
      active = false
    }
  }, [route.day, route.topic, search, topic?.id, question?.id, waitingForSky, remember])
  const select = async (topicId: string, questionId?: string, wait = false) => {
    await remember(topicId, questionId, wait)
    const href = journalHref(route.day, topicId, questionId, wait)
    if (location.pathname + location.search !== href) navigate(href)
  }
  return { topic, question, previous, next, nextTopic, firstSky, waitingForSky, remember, select }
}
