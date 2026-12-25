import { Drawer } from '@mantine/core'
import { RailToggle } from '../shell/railToggle.tsx'
import { ProjectBriefFields } from './ProjectBriefFields.tsx'
import type { CaptureFlow } from './useCaptureFlow.ts'

export function ProjectProgress({ flow, compact, close }: { flow: CaptureFlow; compact: boolean; close: () => void }) {
  const body = (
    <div className="sky-plan-scroll project-review project-progress">
      <ProjectBriefFields flow={flow} compact />
    </div>
  )
  if (compact)
    return (
      <Drawer
        opened
        position="bottom"
        size="80dvh"
        onClose={close}
        title="Project Draft"
        classNames={{ content: 'sky-plan-drawer', body: 'sky-plan-drawer-body', header: 'sky-plan-drawer-head' }}
      >
        {body}
      </Drawer>
    )
  return (
    <aside className="sky-plan-panel" aria-label="Project Draft">
      <header>
        <h2>Project Draft</h2>
        <RailToggle open onClick={close} />
      </header>
      {body}
    </aside>
  )
}
