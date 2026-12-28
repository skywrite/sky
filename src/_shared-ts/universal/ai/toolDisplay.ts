/** Presentation metadata shared by web and CLI chat; keys remain the model-facing tool IDs. */
const TOOL_PRESENTATION: Readonly<Record<string, { displayName: string }>> = {
  me_voice: { displayName: 'Ghostwriter' },
  ai_research: { displayName: 'AI Research' },
  delegate_to_terminal_agent: { displayName: 'Terminal Agent' },
  install_packages: { displayName: 'Install Ubuntu packages' },
  agent_broker: { displayName: 'Agent resources' },
  linked_folders: { displayName: 'Linked folders' },
  buy_item: { displayName: 'Purchasing' },
  ai_image: { displayName: 'AI Image' },
  google_agent: { displayName: 'Google Agent' },
  google_email_trash: { displayName: 'Gmail Trash' },
  google_email_trash_batch: { displayName: 'Gmail Trash' },
  legal_review: { displayName: 'Legal Review' },
  render_view: { displayName: 'Interactive View' },
  save_app: { displayName: 'Save App' },
}

const ACRONYMS = new Set(['ai', 'api', 'dm', 'id', 'pdf', 'srt', 'url'])

/** Keep search batches recognizable even when the first query fills the whole label. */
export function searchQueryLabel(query: unknown): string | undefined {
  if (typeof query === 'string') return query.trim() || undefined
  if (!Array.isArray(query)) return undefined
  const first = query[0]
  if (typeof first !== 'string' || !first.trim()) return undefined
  return query.length > 1 ? `${query.length} queries · ${first.trim()}` : first.trim()
}

/** Resolve labels at render time, so saved calls also use the current name. */
export function toolDisplayName(toolName: string): string {
  const presentation = Object.hasOwn(TOOL_PRESENTATION, toolName) ? TOOL_PRESENTATION[toolName] : undefined
  return (
    presentation?.displayName ??
    toolName
      .split(/[_: ]+/)
      .map((word) => (ACRONYMS.has(word) ? word.toUpperCase() : word.replace(/^\p{L}/u, (c) => c.toUpperCase())))
      .join(' ')
  )
}
