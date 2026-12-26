import { Button } from '@mantine/core'
import type { AgentSummary } from '#lib/agents/types.ts'
import { renderStatic } from '../../editor/wysiwyg/render.ts'
import { RenderedHtml } from '../../lib/renderedHtml.tsx'
import { EditIdentity } from '../EditIdentity.tsx'
import { portrait } from '../pictures.ts'
import { LessonsSettings } from './LessonsSettings.tsx'
import { WorkPolicySettings } from './WorkPolicySettings.tsx'

export function IdentitySettings({
  agent,
  ready,
  pending,
  refresh,
  notebook,
  onToast,
}: {
  agent: AgentSummary
  ready: boolean
  pending: boolean
  refresh: () => void
  notebook?: string
  onToast: (message: string) => void
}) {
  const photo = portrait(agent)
  return (
    <section className="sky-as-pane" aria-label="Identity & Brief">
      <div className="sky-as-pane-head">
        <div>
          <h2>Identity &amp; Brief</h2>
          <p>How {agent.name} appears across Sky and the starting charter saved at creation.</p>
        </div>
        {!pending && (
          <EditIdentity agent={agent} refresh={refresh} notebook={ready ? notebook : undefined} onSaved={onToast} />
        )}
      </div>

      <div className="sky-as-block">
        <div className="sky-as-block-head">Identity</div>
        <div className="sky-as-block-pad">
          <div className="sky-as-set-row">
            <div className="sky-as-set-txt">
              <div className="sky-as-set-label">Display name</div>
              <div className="sky-as-set-sub">
                Folder key <code className="sky-as-code">{agent.key}</code> and links stay permanent.
              </div>
            </div>
            <div className="sky-as-set-ctl">
              <strong>{agent.name}</strong>
            </div>
          </div>
          <div className="sky-as-set-row">
            <div className="sky-as-set-txt">
              <div className="sky-as-set-label">Role</div>
              <div className="sky-as-set-sub">Shown in the directory, chats, and agent header.</div>
            </div>
            <div className="sky-as-set-ctl">{agent.role}</div>
          </div>
          <div className="sky-as-set-row">
            <div className="sky-as-set-txt">
              <div className="sky-as-set-label">Time zone</div>
              <div className="sky-as-set-sub">Inherited from the host notebook for schedules and logs.</div>
            </div>
            <div className="sky-as-set-ctl">{agent.timezone}</div>
          </div>
          <div className="sky-as-set-row">
            <div className="sky-as-set-txt">
              <div className="sky-as-set-label">Profile photo</div>
              <div className="sky-as-set-sub">
                {ready && !photo && agent.portraitRequested && !agent.portraitPending
                  ? 'Sky couldn’t generate the profile photo. Check your image provider settings or upload one.'
                  : 'Upload, regenerate, or download the PNG portrait.'}
              </div>
            </div>
            <div className="sky-as-set-ctl">
              {photo && (
                <Button size="sm" component="a" href={photo.src} download={photo.download}>
                  Download photo
                </Button>
              )}
            </div>
          </div>
        </div>
      </div>

      {!pending && (
        <WorkPolicySettings
          key={agent.registration + '-' + agent.revision}
          agent={agent}
          refresh={refresh}
          onSaved={onToast}
        />
      )}

      {!pending && <LessonsSettings key={agent.registration + '-lessons'} agent={agent} onSaved={onToast} />}

      <div className="sky-as-block">
        <div className="sky-as-block-head">
          <span>Starting Brief</span>
          {ready && notebook ? (
            <a className="sky-as-ext-link" href={notebook + 'settings/me'} target="_blank" rel="noopener noreferrer">
              Edit live profile in notebook ↗
            </a>
          ) : null}
        </div>
        <div className="sky-as-block-pad">
          <p className="sky-as-block-note">
            Saved to <code className="sky-as-code">me/about.md</code> at creation.{' '}
            {!(ready && notebook) && 'Edit the live profile in the agent’s own Sky under Settings → About Me.'}
          </p>
          <div className="sky-as-brief">
            {(
              [
                ...(agent.outcome ? [['Ownership', agent.outcome] as const] : []),
                ['Responsibilities', agent.responsibilities],
                ['Success Criteria', agent.success],
                ['Personality', agent.personality],
              ] as const
            ).map(([label, value]) => (
              <section key={label} className="sky-as-brief-item">
                <h3>{label}</h3>
                <RenderedHtml className="sky-body sky-rendered" html={renderStatic(value)} />
              </section>
            ))}
          </div>
        </div>
      </div>
    </section>
  )
}
