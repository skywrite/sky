import { generateText } from 'ai'
import { aiModel } from '#shared/ai/models.ts'
import { temporary } from '#shared/models/Chat/ChatEngine/streamRetry.ts'

/** Whether the model that does the assignments answers at the moment. */
export async function modelAnswers(): Promise<boolean> {
  const signal = AbortSignal.timeout(60_000)
  try {
    await generateText({ ...aiModel('reasoning', { maxRetries: 0 }), prompt: 'Reply with OK.', abortSignal: signal })
    return true
  } catch (error) {
    // A refusal is an answer too. The next attempt then shows the owner what is wrong.
    return !signal.aborted && !temporary(error)
  }
}
