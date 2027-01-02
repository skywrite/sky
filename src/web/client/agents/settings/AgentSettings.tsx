import { useCallback, useEffect, useRef, useState } from 'react'
import type { AgentAction, AgentSummary } from '#lib/agents/types.ts'
import { inPlace } from '../../shell/inPlace.ts'
import { agentSettingsHref, SETTINGS_SECTION_TITLES, type AgentSettingsSection } from '../routes.ts'
import { AccountsSettings } from './AccountsSettings.tsx'
import { DangerSettings } from './DangerSettings.tsx'
import { IdentitySettings } from './IdentitySettings.tsx'
import { KnowledgeSettings } from './KnowledgeSettings.tsx'
import { MachineSettings } from './MachineSettings.tsx'
import { ModelsSettings } from './ModelsSettings.tsx'
import { PurchasingSettings } from './PurchasingSettings.tsx'
import { SecuritySettings } from './SecuritySettings.tsx'
import { SettingsHub } from './SettingsHub.tsx'
import { SoftwareSettings } from './SoftwareSettings.tsx'
import {
  useAgentCollectionsData,
  useBrokerData,
  useInferenceData,
  useMachineUsage,
  useRepositoriesData,
  useSoftwareData,
} from './useAgentSettingsData.ts'
import './AgentSettings.css'

export function AgentSettings({
  agent,
  section,
  ready,
  pending,
  busy,
  available,
  control,
  refresh,
  remove,
  navigate,
  notebook,
}: {
  agent: AgentSummary
  section: AgentSettingsSection | null
  ready: boolean
  pending: boolean
  busy: boolean
  available: boolean
  control: (action: AgentAction) => void
  refresh: () => void
  remove: (agent: AgentSummary) => void
  navigate: (to: string) => void
  notebook?: string
}) {
  const [toast, setToast] = useState('')
  const timerRef = useRef<number | undefined>(undefined)

  const showToast = useCallback((message: string) => {
    setToast(message)
    window.clearTimeout(timerRef.current)
    timerRef.current = window.setTimeout(() => setToast(''), 3500)
  }, [])

  useEffect(() => () => window.clearTimeout(timerRef.current), [])

  useEffect(() => {
    const pageTitle = section ? SETTINGS_SECTION_TITLES[section] : 'Settings'
    document.title = ['sky', pageTitle, agent.name, 'Agents'].join(' · ')
  }, [section, agent.name])

  const onHub = section === null
  const broker = useBrokerData(
    agent,
    onHub || section === 'accounts' || section === 'security' || section === 'resources',
    showToast,
  )
  const inference = useInferenceData(agent, onHub || section === 'models', showToast)
  const software = useSoftwareData(agent, onHub || section === 'software' || section === 'machine', showToast)
  const usage = useMachineUsage(agent, onHub || section === 'machine')
  const repositories = useRepositoriesData(agent, onHub || section === 'resources')
  const collections = useAgentCollectionsData(agent.key, onHub || section === 'resources')

  const hubHref = agentSettingsHref(agent.key)

  return (
    <>
      {onHub ? (
        <SettingsHub
          agent={agent}
          ready={ready}
          pending={pending}
          busy={busy}
          available={available}
          control={control}
          navigate={navigate}
          broker={broker.report}
          brokerError={broker.loadError}
          inference={inference.status}
          inferenceError={inference.error}
          software={software.status}
          softwareError={software.error}
          usage={usage.usage}
          repositories={repositories.report}
          collections={collections.loaded ? collections.collections : undefined}
        />
      ) : (
        <div className="sky-as">
          <a className="sky-as-back" href={hubHref} onClick={(event) => inPlace(event, () => navigate(hubHref))}>
            ‹ All Settings
          </a>
          {section === 'identity' && (
            <IdentitySettings
              agent={agent}
              ready={ready}
              pending={pending}
              refresh={refresh}
              notebook={notebook}
              onToast={showToast}
            />
          )}
          {section === 'accounts' && (
            <AccountsSettings
              agent={agent}
              report={broker.report}
              error={broker.error}
              notice={broker.notice}
              signInUrl={broker.signInUrl}
              busy={broker.busy}
              send={broker.send}
              reload={broker.reload}
              navigate={navigate}
            />
          )}
          {section === 'purchasing' && <PurchasingSettings agent={agent} navigate={navigate} onToast={showToast} />}
          {section === 'resources' && (
            <KnowledgeSettings
              agent={agent}
              broker={broker}
              ready={ready}
              collections={collections.collections}
              collectionsLoaded={collections.loaded}
              collectionsError={collections.error}
              repositories={repositories.report}
              repositoriesError={repositories.error}
              repositoriesBusy={repositories.busy}
              sendRepository={repositories.send}
              clearRepositoryError={repositories.clearError}
              navigate={navigate}
              onToast={showToast}
            />
          )}
          {section === 'models' && (
            <ModelsSettings
              refresh={refresh}
              onSaved={showToast}
              agent={agent}
              ready={ready}
              notebook={notebook}
              status={inference.status}
              error={inference.error}
              saveError={inference.saveError}
              saving={inference.saving}
              save={inference.save}
              reload={inference.reload}
            />
          )}
          {section === 'machine' && (
            <MachineSettings
              agent={agent}
              ready={ready}
              pending={pending}
              busy={busy}
              onRestart={() => {
                setToast('')
                control('restart')
              }}
              usage={usage.usage}
              usageFailed={usage.failed}
              reloadUsage={usage.reload}
              software={software.status}
              notebook={notebook}
              refresh={refresh}
              onToast={showToast}
            />
          )}
          {section === 'security' && (
            <SecuritySettings
              agent={agent}
              report={broker.report}
              error={broker.error}
              busy={broker.busy}
              send={broker.send}
              reload={broker.reload}
              navigate={navigate}
            />
          )}
          {section === 'software' && (
            <SoftwareSettings
              agent={agent}
              ready={ready}
              notebook={notebook}
              status={software.status}
              error={software.error}
              saveError={software.saveError}
              saving={software.saving}
              send={software.send}
              reload={software.reload}
              navigate={navigate}
            />
          )}
          {section === 'danger' && (
            <DangerSettings
              agent={agent}
              ready={ready}
              pending={pending}
              busy={busy}
              available={available}
              control={control}
              remove={remove}
            />
          )}
        </div>
      )}
      {toast && (
        <div className="sky-as-toast" role="status" aria-live="polite">
          {toast}
        </div>
      )}
    </>
  )
}
