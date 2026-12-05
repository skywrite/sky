/** A message's archive link, the form slack:follow:message takes; a reply names its thread root too. */
export function messageLink(workspace: string, channelId: string, ts: string, threadTs?: string): string {
  const base = `${workspace.replace(/\/$/, '')}/archives/${channelId}/p${ts.replace('.', '')}`
  return threadTs && threadTs !== ts ? `${base}?thread_ts=${threadTs}&cid=${channelId}` : base
}

export function isEnterpriseSlackWorkspace(origin: string): boolean {
  return /\.enterprise\.slack(?:-gov)?\.com$/.test(new URL(origin).hostname)
}

/** The web destination Slack offers on its native-app launch page. */
export function browserMessageLink(workspace: string, channelId: string, ts: string, threadTs?: string): string {
  const url = new URL(messageLink(workspace, channelId, ts))
  url.pathname = url.pathname.replace('/archives/', '/messages/')
  if (threadTs && threadTs !== ts) url.searchParams.set('thread_ts', threadTs)
  url.searchParams.set('skip_today', '1')
  return url.href
}
