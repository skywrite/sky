import { Loader } from '@mantine/core'
import type { LinkedInImport, LinkedInImportPhase } from '#lib/linkedin/types.ts'
import { SOCIAL_NETWORK_LABEL, type SocialImport, type SocialNetwork } from '#lib/social/types.ts'
import { CredentialIcon } from '../settings/settingsCredentialIcons.tsx'

function headingFor(phase: LinkedInImportPhase, networkName: string): string {
  switch (phase) {
    case 'opening':
      return `Opening ${networkName}…`
    case 'signing_in':
      return 'Waiting for your approval'
    case 'waiting':
      return 'Finishing sign-in…'
    case 'needs_user':
      return 'Needs your attention'
    case 'loading_profile':
      return 'Loading profile…'
    case 'reading':
      return 'Reading profile…'
    case 'preparing':
      return 'Preparing your draft…'
  }
}

export function PeopleImportProgress({
  job,
  network,
}: {
  job?: SocialImport | LinkedInImport
  network?: SocialNetwork
}) {
  const activeNetwork: SocialNetwork = network ?? (job && 'network' in job ? job.network : 'linkedin')
  const networkName = SOCIAL_NETWORK_LABEL[activeNetwork]
  // Jobs already running when Sky updates may have only the original status text.
  const phase: LinkedInImportPhase =
    job?.phase ??
    (job?.stage.startsWith('Preparing')
      ? 'preparing'
      : job?.stage.startsWith('Reading')
        ? 'reading'
        : job?.stage.startsWith('The requested profile is open')
          ? 'loading_profile'
          : /sign.in|verification|approve/i.test(job?.stage ?? '')
            ? 'needs_user'
            : 'opening')
  const active = phase === 'preparing' ? 2 : phase === 'reading' || phase === 'loading_profile' ? 1 : 0
  const waiting = phase === 'signing_in' || phase === 'needs_user'
  const elapsed = job?.elapsedSeconds
  return (
    <section
      className="sky-people-import-progress"
      aria-label={`${networkName} import progress`}
      data-waiting={waiting}
    >
      <div className="sky-people-import-activity">
        <span className="sky-people-import-indicator" aria-hidden="true">
          {waiting ? <CredentialIcon name="lock" size={26} /> : <Loader size={26} />}
        </span>
        <div role="status" aria-live="polite" className="sky-people-import-status">
          <strong>{headingFor(phase, networkName)}</strong>
          <p>{job?.stage ?? `Opening your selected browser for this ${networkName} import…`}</p>
        </div>
        {elapsed !== undefined && (
          <span className="sky-people-import-elapsed" aria-label={`${elapsed} seconds elapsed`}>
            {elapsed >= 60 ? `${Math.floor(elapsed / 60)}m ${elapsed % 60}s` : `${elapsed}s`}
          </span>
        )}
      </div>
      <ol className="sky-people-import-steps" aria-label="Import steps">
        {['Open profile', 'Read profile', 'Prepare draft'].map((label, index) => (
          <li
            key={label}
            data-state={index < active ? 'done' : index === active ? 'active' : 'waiting'}
            aria-current={index === active ? 'step' : undefined}
          >
            <span aria-hidden="true">{index < active ? <CredentialIcon name="check" size={14} /> : index + 1}</span>
            {label}
          </li>
        ))}
      </ol>
    </section>
  )
}
