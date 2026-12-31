import type { NeedsResponseItem } from '#lib/needsResponse/types.ts'
import type { Need } from '../../../service/handler/needsYou/types.ts'
import { AssignmentDialog } from './AssignmentDialog.tsx'
import { BrowserHandoffDialog } from './BrowserHandoffDialog.tsx'
import { CodeReviewDialog } from './CodeReviewDialog.tsx'
import { DecisionDialog } from './DecisionDialog.tsx'
import type { DialogProps } from './dialog.ts'
import { FolderDialog } from './FolderDialog.tsx'
import { MessageDialog } from './MessageDialog.tsx'
import { ProjectDialog } from './ProjectDialog.tsx'
import { PromiseDialog } from './PromiseDialog.tsx'
import { SendDialog } from './SendDialog.tsx'

/** The open row's work. Each kind is settled the way its own page settles it. */
export function NeedDialog({
  need,
  waiting,
  select,
  ...rest
}: Omit<DialogProps<Need['type']>, 'need'> & {
  need: Need
  waiting: NeedsResponseItem[]
  select: (message: NeedsResponseItem) => void
}) {
  switch (need.type) {
    case 'browser':
      return <BrowserHandoffDialog key={need.id} need={need} {...rest} />
    case 'message':
      return (
        <MessageDialog
          // Another message, or a newer version of this one, starts afresh.
          key={JSON.stringify([need.id, need.version])}
          need={need}
          waiting={waiting}
          select={select}
          {...rest}
        />
      )
    case 'decision':
      return <DecisionDialog need={need} {...rest} />
    case 'project':
      return <ProjectDialog need={need} {...rest} />
    case 'code-review':
      return <CodeReviewDialog key={need.id} need={need} {...rest} />
    case 'assignment':
      return <AssignmentDialog need={need} {...rest} />
    case 'folder':
      return <FolderDialog need={need} {...rest} />
    case 'send':
      return <SendDialog need={need} {...rest} />
    case 'promise':
      return <PromiseDialog need={need} {...rest} />
    case 'page':
      return null
  }
}
