import type { AgentSummary } from '#lib/agents/types.ts'

export interface Picture {
  src: string
  title: string
  download: string
}

const png = (title: string) => title.replace(/[^a-zA-Z0-9-]+/g, '-') + '.png'

export function portrait(agent?: Pick<AgentSummary, 'key' | 'name' | 'portraitVersion'>): Picture | undefined {
  if (agent?.portraitVersion === undefined) return
  return {
    src: '/agents/_api/' + encodeURIComponent(agent.key) + '/portrait?v=' + agent.portraitVersion,
    title: agent.name + '’s photo',
    download: png(agent.name + '-portrait'),
  }
}

export function chatPicture(agent: string, requestId: string, title: string): Picture {
  return {
    src: '/agents/_api/' + encodeURIComponent(agent) + '/chat/' + encodeURIComponent(requestId) + '/image',
    title,
    download: png(title),
  }
}
