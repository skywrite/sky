import { settingsHref } from '../settings/settingsRoutes.ts'
import { Actions } from './Actions.tsx'

/** Nothing is connected yet: one thing to do, and what it lets Sky see. */
export function FirstVisit({ navigate }: { navigate: (path: string) => void }) {
  return (
    <section className="sky-ny-group" data-first>
      <Actions
        navigate={navigate}
        acts={[
          {
            label: 'Connect Slack or email',
            effect: 'Sky reads what is already there. It sends nothing.',
            primary: true,
            href: settingsHref('connections'),
          },
        ]}
      />
    </section>
  )
}
