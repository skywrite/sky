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
    settled(
      verb === 'dataset'
        ? approve
          ? 'Applied the change to ' + to + '.'
          : 'Declined the change to ' + to + '.'
        : approve
          ? `${name} sent it to ${to}.`
          : `${name} did not send it.`,
    )
  }
  return (
    <Sheet need={need} close={close} navigate={navigate}>
      <article className="sky-ny-paper">
        {subject && <h3>{subject}</h3>}
        <p className="sky-ny-paper-by">{verb === 'dataset' ? 'Dataset · ' + to : 'From ' + from + ' to ' + to}</p>
        <p style={{ whiteSpace: 'pre-wrap' }}>{text}</p>
      </article>
      <Actions
        navigate={navigate}
        acts={[
          {
            label: verb === 'dataset' ? 'Approve once' : verb === 'send' ? 'Approve and send' : 'Approve and submit',
            effect:
              verb === 'dataset'
                ? 'Only this change will be applied. Review it in Datasets.'
                : 'It goes out exactly as you see it, and can’t be taken back.',
            primary: true,
            run: () => review(true),
          },
          { label: verb === 'dataset' ? 'Decline' : 'Don’t send', run: () => review(false) },
          tomorrow(props),
        ]}
      />
    </Sheet>
  )
}
