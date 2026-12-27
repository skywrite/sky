import './PhotoHistory.css'
import { Button } from '@mantine/core'
import { attachmentVersionHref } from './mediaTypes.ts'

/** One version of a photo, as the service lists it. */
export interface PhotoVersion {
  /** The version's file name in the photo's history */
  id: string
  /** What made it: Original, Cropped, Rotated, Cropped and rotated, Edited elsewhere */
  label: string
  /** When it was made, `YYYY-MM-DD HH:MM` */
  made: string
  /** True for the version the photo is right now */
  current: boolean
}

/**
 * The versions of a photo Sky has edited, newest first, in the viewer's Details. A version opens
 * at full size in a new tab, or goes back in the photo's place. Putting one back adds nothing and
 * removes nothing: the list stays as it is and a different row becomes the current one.
 */
export function PhotoHistory({
  docPath,
  file,
  versions,
  restoring,
  revealLabel,
  onRestore,
  onReveal,
}: {
  docPath: string
  file: string
  versions: readonly PhotoVersion[]
  /** The version being put back right now, if one is */
  restoring: string | null
  /** The file manager's name on this computer, such as "Show in Finder" */
  revealLabel: string
  onRestore: (version: PhotoVersion) => void
  /** Left out when the viewer is not running on the computer that holds the files */
  onReveal?: () => void
}) {
  return (
    <section className="sky-mv-sec" data-section="history">
      <div className="sky-mv-sec-h">
        <span>History</span>
        {onReveal ? (
          <Button
            size="compact-xs"
            variant="primary-quiet"
            aria-label={`${revealLabel}: earlier versions`}
            onClick={onReveal}
          >
            {revealLabel}
          </Button>
        ) : null}
      </div>
      <ol className="sky-ph-list">
        {versions.map((version) => {
          const original = version.label === 'Original'
          const name = original ? 'the original' : `the version from ${version.made}`
          return (
            <li key={version.id} className="sky-ph-row" data-current={version.current ? 'true' : undefined}>
              <a
                className="sky-ph-thumb"
                href={attachmentVersionHref(docPath, file, version.id)}
                target="_blank"
                rel="noreferrer"
                aria-label={`Open ${name} at full size`}
              >
                <img src={attachmentVersionHref(docPath, file, version.id, 160)} alt="" loading="lazy" />
              </a>
              <span className="sky-ph-what">
                <span className="sky-ph-label">{version.label}</span>
                {original ? null : <span className="sky-ph-made">{version.made}</span>}
              </span>
              {version.current ? (
                <span className="sky-mv-face-badge">Current</span>
              ) : (
                <Button
                  size="xs"
                  aria-label={`Restore ${name}`}
                  loading={restoring === version.id}
                  disabled={restoring !== null && restoring !== version.id}
                  onClick={() => onRestore(version)}
                >
                  Restore
                </Button>
              )}
            </li>
          )
        })}
      </ol>
    </section>
  )
}
