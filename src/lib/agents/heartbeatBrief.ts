export const heartbeatBrief = `Start from my brief and follow through on unfinished responsibilities.

Review my commitments, open to-dos, reminders, projects, responsibilities in About Me and material shared with me.
Notice upcoming commitments, changed facts and opportunities that need attention.
Continue accepted work and investigate anything that has stalled. When an item needs a decision, check for independent work that can continue.
Respect explicit pauses, approvals and limits. Stay quiet when there is nothing useful to do.`

const projectBrief = heartbeatBrief.replace(
  'Continue accepted work and investigate anything that has stalled.',
  'Hand work to Projects.',
)

const originalBrief = `Look for timely work within my role.

Review my commitments, open to-dos, reminders, projects, responsibilities in About Me and material shared with me.
Notice upcoming commitments, changed facts and opportunities that need attention.
Suggest a next step when the owner wants to decide first. Otherwise make useful progress within my authority.
Leave existing assignments to Projects. Stay quiet when there is nothing useful to do.`

// An app-only update can precede migration of the notebook. A custom charter always wins.
export function currentHeartbeatBrief(brief: string) {
  const text = brief.trim().replaceAll('\r\n', '\n')
  return text === originalBrief || text === projectBrief ? heartbeatBrief : brief
}
