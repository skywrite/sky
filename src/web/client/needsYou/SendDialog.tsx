import { request } from '../agents/request.ts'
import { Actions } from './Actions.tsx'
import { type DialogProps, tomorrow } from './dialog.ts'
import { Sheet } from './Sheet.tsx'

/** Words an agent wants to send out: exactly what goes, from whom and to whom. */
export function SendDialog(props: DialogProps<'send'>) {
  const { need, close, navigate, settled } = props
  const { agent, name, registration, request: id, from, to, subject, text, verb } = need
  const review = async (approve: boolean) => {
    await request(`/${agent}/broker`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'review', id, approve, registration }),
    })
    settled(approve ? `${name} sent it to ${to}.` : `${name} did not send it.`)
  }
  return (
    <Sheet need={need} close={close} navigate={navigate}>
      <article className="sky-ny-paper">
        {subject && <h3>{subject}</h3>}
        <p className="sky-ny-paper-by">
          From {from} to {to}
        </p>
        <p>{text}</p>
      </article>
      <Actions
        navigate={navigate}
        acts={[
          {
            label: verb === 'send' ? 'Approve and send' : 'Approve and submit',
            effect: 'It goes out exactly as you see it, and can’t be taken back.',
            primary: true,
            run: () => review(true),
          },
          { label: 'Don’t send', run: () => review(false) },
          tomorrow(props),
        ]}
      />
    </Sheet>
  )
}
