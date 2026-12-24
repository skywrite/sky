import { shortLabel } from '../day/dayFiles.tsx'
import { fileHref } from '../explorer/explorer.tsx'
import { inPlace } from '../shell/inPlace.ts'
import { Actions } from './Actions.tsx'
import { ask } from './api.ts'
import { type DialogProps, tomorrow } from './dialog.ts'
import { Sheet } from './Sheet.tsx'

/** A promise from a daily summary, in the words it was recorded in, and the ways to be done with it. */
export function PromiseDialog(props: DialogProps<'promise'>) {
  const { need, today, close, navigate, setAside } = props
  const source = fileHref(need.file)
  return (
    <Sheet need={need} close={close} navigate={navigate}>
      <blockquote className="sky-ny-quote">
        <p>{need.words}</p>
        <footer>
          <span>
            In the{' '}
            <a
              className="sky-ny-link"
              href={source}
              onClick={(event) => inPlace(event, () => navigate(source))}
            >{`summary of ${shortLabel(need.day)}`}</a>
          </span>
        </footer>
      </blockquote>
      <Actions
        navigate={navigate}
        acts={[
          {
            label: 'Add to Today',
            effect: `It joins today’s to-dos: ${need.todo}.`,
            primary: true,
            run: async () => {
              const id = crypto.randomUUID()
              await ask(`/day/${today}/item/add`, {
                kind: 'todos',
                text: need.todo,
                category: need.list,
                requestId: id,
              })
              await setAside('today', `On today’s to-dos: ${need.todo}.`, () => ask(`/day/${today}/item/undo`, { id }))
            },
          },
          { label: 'I did this', run: () => setAside('done', `Done: ${need.todo}.`) },
          tomorrow(props),
          { label: 'Not a promise', run: () => setAside('not-promised', `${need.line.text} Not a promise.`) },
        ]}
      />
    </Sheet>
  )
}
