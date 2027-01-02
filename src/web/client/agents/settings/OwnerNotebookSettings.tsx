import { Button, Switch } from '@mantine/core'
import type { useBrokerData } from './useAgentSettingsData.ts'

const documents = [
  { key: 'about', label: 'About Me', description: 'Your identity and background from me/about.md.' },
  {
    key: 'soul',
    label: 'Soul',
    description: 'Your principles from me/soul.md, when present. They don’t change tool permissions.',
  },
] as const

export function OwnerNotebookSettings({ name, broker }: { name: string; broker: ReturnType<typeof useBrokerData> }) {
  const { report, busy, send, reload, error } = broker
  const sharing = report?.notebook
  return (
    <section className="sky-as-block" aria-label="Owner Notebook">
      <div className="sky-as-block-head">Owner Notebook</div>
      <div className="sky-as-block-pad">
        <p className="sky-as-block-note">
          {name} has read-only access to the documents you select. Changes apply on the next read. Shared Collections
          can grant access separately.
        </p>
        {report && sharing
          ? documents.map(({ key, label, description }) => (
              <div className="sky-as-set-row" key={key}>
                <div className="sky-as-set-txt">
                  <label className="sky-as-set-label" htmlFor={'share-owner-' + key}>
                    {label}
                  </label>
                  <div className="sky-as-set-sub" id={'owner-' + key + '-detail'}>
                    {description}
                  </div>
                </div>
                <div className="sky-as-set-ctl">
                  <Switch
                    id={'share-owner-' + key}
                    aria-label={'Share ' + label}
                    aria-describedby={'owner-' + key + '-detail'}
                    checked={sharing[key]}
                    disabled={busy}
                    onChange={(event) =>
                      void send({
                        action: 'notebook',
                        version: sharing.version,
                        document: key,
                        shared: event.currentTarget.checked,
                      })
                    }
                  />
                </div>
              </div>
            ))
          : !error && (
              <p>{report ? 'Update the owner’s Sky to manage notebook sharing.' : 'Loading sharing settings…'}</p>
            )}
        {report?.settings.paused && (
          <p className="sky-as-block-note">
            Broker access is paused. Sharing resumes when you re-enable it in Security.
          </p>
        )}
        {error && (
          <div role="alert">
            <p>
              Could not confirm notebook sharing for {name}. {error}
            </p>
            <Button variant="default" onClick={() => void reload()}>
              Refresh settings
            </Button>
          </div>
        )}
      </div>
    </section>
  )
}
