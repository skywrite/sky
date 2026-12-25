import { changeDetails, describeChange } from '#lib/agents/folders/protocol.ts'
import { request } from '../agents/request.ts'
import { agentSettingsHref } from '../agents/routes.ts'
import { Actions } from './Actions.tsx'
import { type DialogProps, tomorrow } from './dialog.ts'
import { Sheet } from './Sheet.tsx'

export function FolderDialog(props: DialogProps<'folder'>) {
  const { need, close, navigate, settled } = props
  const { agent, name, registration, request: id, folder, change } = need
  const review = async (approve: boolean) => {
    await request('/' + agent + '/broker', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'review', id, approve, registration }),
    })
    settled(
      approve ? 'Approved for ' + name + ' in “' + folder + '”.' : 'Declined the request from ' + name + '.',
      agentSettingsHref(agent, 'resources'),
    )
  }
  return (
    <Sheet need={need} close={close} navigate={navigate}>
      <article className="sky-ny-paper">
        {change.op === 'folder.request' && <h3>{describeChange(change)}</h3>}
        {need.folderScope && <p className="sky-ny-paper-by">{need.folderScope}</p>}
        {'content' in change && <p className="sky-ny-paper-by">Proposed contents</p>}
        <p style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{changeDetails(change)}</p>
      </article>
      <Actions
        navigate={navigate}
        acts={[
          {
            label: change.op === 'folder.request' ? 'Change access' : 'Approve once',
            primary: true,
            run: () => review(true),
          },
          { label: 'Decline', run: () => review(false) },
          tomorrow(props),
        ]}
      />
    </Sheet>
  )
}
