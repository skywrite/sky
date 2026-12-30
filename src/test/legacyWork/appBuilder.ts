import type { z } from 'zod'
import type { AgentWorkContext } from '#lib/agents/work/ai.ts'
import { appBuilder as builder } from '#lib/agents/work/appBuilder.ts'
import type { AssignmentWorkspace } from '#lib/agents/work/assignmentWorkspace.ts'
import type { AssignmentTerminal } from '#lib/agents/work/terminalAssignment.ts'
import type { AppsStore } from '#lib/views/apps.ts'
import type { ItemDecision } from '#lib/views/decisions.ts'

// Reproduce the original Work-specific stamps only when constructing a pre-upgrade fixture.
export function appBuilder(
  apps: AppsStore,
  owner: { key: string; name: string },
  workId: string,
  home: AssignmentWorkspace,
  choices: (slug: string) => z.infer<typeof ItemDecision>[] = () => [],
  findings?: AgentWorkContext['upgradeReview'],
  terminal?: AssignmentTerminal,
) {
  return builder(apps, owner, home, {
    terminal,
    findings,
    history: {
      use: async () => {},
      appFiles: (slug, _key, link, published) => ({
        workspace: !published || workId === link ? home : undefined,
        selected: choices(slug),
        source: workId,
        link: workId,
      }),
    },
  })
}
