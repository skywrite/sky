import type { AgentChat } from '#lib/agents/assignments.ts'
import { chatStreamType, readChatStream, type ChatObserver } from '#lib/agents/chatStream.ts'

export async function requestChat(agent: string, requestId: string, init: RequestInit, observe: ChatObserver) {
  const headers = new Headers(init.headers)
  headers.set('Accept', chatStreamType)
  const response = await fetch('/agents/_api/' + agent + '/chat', { cache: 'no-store', ...init, headers })
  if (!response.headers.get('content-type')?.startsWith(chatStreamType)) return json<AgentChat>(response)
  return readChatStream(response, agent, requestId, observe, (value) => value as AgentChat)
}

export async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch('/agents/_api' + path, { cache: 'no-store', ...init })
  return json<T>(response)
}

async function json<T>(response: Response): Promise<T> {
  const data = await response.json().catch(() => null)
  if (!response.ok || !data)
    throw new Error(data?.message || 'Could not reach the agents service. Check your Sky connection and try again.')
  return data
}
