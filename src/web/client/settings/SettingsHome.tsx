import { useEffect, useState } from 'react'
import { effortLabel } from '#universal/ai/effort.ts'
import { prettyModel, PROVIDER_LABEL } from '#universal/ai/modelName.ts'
import { VOICE_CHAT_MODEL } from '#universal/ai/speech.ts'
import { inPlace } from '../shell/inPlace.ts'
import { HOME_SECTIONS, homeRowHref } from './homeSections.ts'
import { ModelIcon } from './models/ModelIcon.tsx'
import { effortText, serviceTier } from './models/presets.ts'
import { type SettingsData, useSettings } from './settings.tsx'
import { plural } from './settingsBlocks.tsx'
import type { ConnectionsData } from './settingsConnections.tsx'
import { SETTINGS_PAGES, type SettingsSection } from './settingsRoutes.ts'
import { SettingsSectionIcon } from './SettingsSectionIcon.tsx'
import './SettingsHome.css'

const THEME_LABEL: Record<SettingsData['theme'], string> = { system: 'System', light: 'Light', dark: 'Dark' }

const HUB_DESCRIPTION: Partial<Record<SettingsSection, string>> = {
  speech: 'File transcription, voice calls, live dictation, and podcast hosts.',
  updates: 'What each recent update brought to this installation.',
}

type BadgeTone = 'blue' | 'mint' | 'violet' | 'orange' | 'green' | 'quiet'

const SECTION_TONE: Record<SettingsSection, BadgeTone> = {
  appearance: 'blue',
  updates: 'mint',
  'about-me': 'blue',
  'writing-voice': 'violet',
  'spelling-grammar': 'mint',
  models: 'blue',
  'coding-harness': 'mint',
  speech: 'violet',
  prompts: 'orange',
  'files-folders': 'blue',
  'day-review': 'orange',
  reminders: 'mint',
  connections: 'green',
  payments: 'mint',
  'browser-automation': 'blue',
  extensions: 'violet',
  advanced: 'quiet',
  experimental: 'orange',
  about: 'blue',
}

function shortDir(dir: string): string {
  const parts = dir.split('/').filter(Boolean)
  if (parts.length >= 2 && (parts[0] === 'Users' || parts[0] === 'home')) {
    return `~/${parts.slice(2).join('/')}`
  }
  return dir
}

function rowSummary(
  section: SettingsSection,
  data: SettingsData | null,
  connections: ConnectionsData | null,
  paymentsSummary: { primary: string; secondary: string; paused: boolean } | null,
): { primary?: string; secondary?: string; isListValue?: boolean } {
  if (!data) return {}
  switch (section) {
    case 'appearance':
      return {
        primary: THEME_LABEL[data.theme] ?? undefined,
        secondary: data.textSize === 'large' ? 'Larger text' : 'Default text',
        isListValue: true,
      }
    case 'models': {
      const chat = data.models?.find((row) => row.role === 'chat')
      const preset = chat && data.profiles?.find((profile) => profile.name === chat.profile)
      if (!preset) return {}
      const effort = chat.chatEffort ? `${effortLabel(chat.chatEffort)} effort` : effortText(preset, true)
      return {
        primary: prettyModel(preset.model),
        secondary: [PROVIDER_LABEL[preset.provider] ?? preset.provider, effort].filter(Boolean).join(' · '),
        isListValue: true,
      }
    }
    case 'coding-harness':
      return { primary: 'Herdr Desktop', secondary: 'Codex, Claude Code, Pi' }
    case 'about-me':
      return {
        primary: (data.memoryNotes ?? 0) > 0 ? plural(data.memoryNotes, 'memory', 'memories') : 'Profile & bio',
        secondary: 'Personal context',
      }
    case 'writing-voice': {
      const active = data.writingVoice?.choices?.find((choice) => choice.value === data.writingVoice?.profile)
      return {
        primary: active?.label ?? data.writingVoice?.profile ?? 'Writing preferences',
        secondary: 'Shared rules & examples',
      }
    }
    case 'spelling-grammar': {
      const spelling = data.proofread?.spelling !== false
      const grammar = data.proofread?.grammar !== false
      return {
        primary:
          spelling && grammar ? 'Spelling & grammar on' : spelling ? 'Spelling only' : grammar ? 'Grammar only' : 'Off',
        secondary: grammar ? 'Local + Cerebras' : 'Local check',
      }
    }
    case 'speech':
      return {
        primary: data.voice?.current ? `${prettyModel(data.voice.current)} voice` : 'Voice & audio',
        secondary: prettyModel(VOICE_CHAT_MODEL),
      }
    case 'prompts':
      return {
        primary: 'Task instructions',
        secondary: 'Visual & Markdown editor',
      }
    case 'files-folders':
      return {
        primary: data.notebook?.dir ? shortDir(data.notebook.dir) : 'Notebook folders',
        secondary: data.notebook?.editor ? `Editor: ${data.notebook.editor}` : 'No editor set',
      }
    case 'day-review': {
      const hours = data.dayReview?.idleHours ?? 5
      return {
        primary: hours > 0 ? `After ${plural(hours, 'idle hr', 'idle hrs')}` : 'Automatic start off',
        secondary: data.dayReview?.multiDayCatchUp ? 'Multi-day Catch-up on' : 'Daily review',
      }
    }
    case 'reminders': {
      const on = data.reminders?.autoRollover !== false
      const days = data.reminders?.expireDays ?? 3
      return {
        primary: on ? 'Auto-rollover on' : 'Manual rollover',
        secondary: on && days > 0 ? `Expires after ${plural(days, 'day')}` : 'No auto-expiry',
      }
    }
    case 'connections': {
      const googleCount = connections?.google?.accounts?.length ?? 0
      const keyCount = connections?.providerKeys
        ? Object.values(connections.providerKeys).filter(Boolean).length
        : (data.providers?.length ?? 0)
      const parts: string[] = []
      if (googleCount > 0) parts.push(plural(googleCount, 'Google account'))
      if (keyCount > 0) parts.push(plural(keyCount, 'API key'))
      return {
        primary: parts.join(' · ') || 'Accounts & keys',
        secondary: 'Google, Slack, Beeper, Notion',
      }
    }
    case 'payments':
      return paymentsSummary
        ? { primary: paymentsSummary.primary, secondary: paymentsSummary.secondary }
        : { primary: 'Methods & rules', secondary: 'Approve every purchase' }
    case 'browser-automation':
      return {
        primary: 'Sign-in & vaults',
        secondary: 'Brave, 1Password, Passkeys',
      }
    case 'extensions':
      return {
        primary: 'Installed add-ons',
        secondary: 'Services & tools',
      }
    case 'advanced': {
      const count = data.advanced?.sections?.reduce((sum, sec) => sum + sec.rows.length, 0) ?? 0
      return {
        primary: 'config.jsonc',
        secondary: count > 0 ? plural(count, 'key') : 'Configuration view',
      }
    }
    case 'experimental': {
      const active = [
        data.experimental?.contextPreflight,
        data.experimental?.jevBrowser,
        data.experimental?.outbox,
      ].filter(Boolean).length
      return {
        primary: active > 0 ? `${active} active` : 'All off',
        secondary: 'Opt-in previews',
      }
    }
    case 'about':
      return {
        primary: data.about?.version || 'Current build',
        secondary: data.about?.date || 'Service & updates',
      }
    case 'updates':
      return {
        primary: 'Release notes',
        secondary: 'What each update brought',
      }
  }
}

let cachedConnections: ConnectionsData | null = null

/**
 * Settings Hub: two tinted summary hero cards above every settings section, grouped cleanly
 * with tinted icons, descriptions, and live status summaries. Works across desktop and phone.
 */
export function SettingsHome({ agent, navigate }: { agent: boolean; navigate: (to: string) => void }) {
  const { data } = useSettings()
  const [connections, setConnections] = useState<ConnectionsData | null>(cachedConnections)
  const [paymentsSummary, setPaymentsSummary] = useState<{
    primary: string
    secondary: string
    paused: boolean
  } | null>(null)

  useEffect(() => {
    const controller = new AbortController()
    void fetch('/settings/_api/connections?accountsOnly=true', { signal: controller.signal })
      .then((response) => (response.ok ? (response.json() as Promise<ConnectionsData>) : null))
      .then((next) => {
        if (next && !controller.signal.aborted) {
          cachedConnections = next
          setConnections(next)
        }
      })
      .catch(() => {})
    if (!agent) {
      void fetch('/money/_api/summary', { signal: controller.signal })
        .then((response) =>
          response.ok ? (response.json() as Promise<{ primary: string; secondary: string; paused: boolean }>) : null,
        )
        .then((next) => {
          if (next && !controller.signal.aborted) setPaymentsSummary(next)
        })
        .catch(() => {})
    }
    return () => controller.abort()
  }, [agent])

  const chat = data?.models?.find((row) => row.role === 'chat')
  const chatPreset = chat && data?.profiles?.find((profile) => profile.name === chat.profile)
  const chatEffort = chatPreset
    ? chat?.chatEffort
      ? `${effortLabel(chat.chatEffort)} effort`
      : effortText(chatPreset, true)
    : null
  const chatMeta = chatPreset
    ? [PROVIDER_LABEL[chatPreset.provider] ?? chatPreset.provider, serviceTier(chatPreset), chatEffort]
        .filter(Boolean)
        .join(' · ')
    : 'Choose models for conversations, tasks, and tools'

  const activeProviders = connections?.providerKeys
    ? Object.entries(connections.providerKeys)
        .filter(([, source]) => source !== null)
        .map(([id]) => PROVIDER_LABEL[id] ?? (id === 'typesafe' ? 'TypeSafe' : id))
    : (data?.providers ?? []).map((id) => PROVIDER_LABEL[id] ?? id)
  const googleCount = connections?.google.accounts.length ?? 0
  const keyCount = activeProviders.length
  const connectionsHeadline =
    googleCount > 0 && keyCount > 0
      ? `${plural(googleCount, 'account')} · ${plural(keyCount, 'API key')}`
      : googleCount > 0
        ? `${plural(googleCount, 'Google account')} connected`
        : keyCount > 0
          ? `${plural(keyCount, 'provider key')} active`
          : 'Connect accounts & keys'
  const connectionsDetail =
    activeProviders.length > 0
      ? `Keys ready: ${activeProviders.slice(0, 4).join(', ')}${activeProviders.length > 4 ? ` +${activeProviders.length - 4}` : ''}`
      : 'Connect Google, Slack, Beeper, Notion, and AI provider keys'

  const modelsHref = SETTINGS_PAGES.models.href
  const connectionsHref = SETTINGS_PAGES.connections.href

  return (
    <div className="sky-main" data-settings-section="home">
      <div className="sky-scroll">
        <div className="sky-col sky-set sky-hub">
          <div className="sky-set-heading">
            <h1>Settings</h1>
            <p>Personalize Sky, connect your accounts, and tune models and notebook behavior.</p>
          </div>

          <section className="sky-hub-hero-grid" aria-label="Settings overview">
            <article className="sky-hub-hero" data-tone="blue">
              <header>
                <span className="sky-hub-hero-icon" aria-hidden="true">
                  <SettingsSectionIcon section="models" size={18} className="" />
                </span>
                <h2>Default Chat Model</h2>
              </header>
              <strong className="sky-hub-hero-primary">
                {chatPreset ? prettyModel(chatPreset.model) : data ? 'Choose a preset' : 'Loading…'}
              </strong>
              <p>{chatMeta}</p>
              <footer>
                <span className={chatPreset ? 'sky-set-status' : 'sky-set-off'}>
                  {chatPreset ? 'Ready' : data ? 'Not set' : 'Checking…'}
                </span>
                <a
                  className="sky-hub-hero-link"
                  href={modelsHref}
                  onClick={(event) => inPlace(event, () => navigate(modelsHref))}
                >
                  Configure models
                  <ModelIcon name="right" />
                </a>
              </footer>
            </article>

            <article className="sky-hub-hero" data-tone="mint">
              <header>
                <span className="sky-hub-hero-icon" aria-hidden="true">
                  <SettingsSectionIcon section="connections" size={18} className="" />
                </span>
                <h2>Connected Services</h2>
              </header>
              <strong className="sky-hub-hero-primary">{connections || data ? connectionsHeadline : 'Loading…'}</strong>
              <p>{connectionsDetail}</p>
              <footer>
                <span
                  className={
                    connections?.accessError
                      ? 'sky-set-off'
                      : googleCount > 0 || keyCount > 0
                        ? 'sky-set-status'
                        : 'sky-set-off'
                  }
                >
                  {connections?.accessError
                    ? 'Needs attention'
                    : googleCount > 0 || keyCount > 0
                      ? 'Configured'
                      : 'Not connected'}
                </span>
                <a
                  className="sky-hub-hero-link"
                  href={connectionsHref}
                  onClick={(event) => inPlace(event, () => navigate(connectionsHref))}
                >
                  Manage connections
                  <ModelIcon name="right" />
                </a>
              </footer>
            </article>
          </section>

          {HOME_SECTIONS.filter((section) => agent || !section.agent).map((section) => (
            <section
              className="sky-hub-group"
              data-cont={section.heading === null ? 'true' : undefined}
              key={section.pages[0]}
              aria-label={section.heading ?? undefined}
            >
              {section.heading && <h2 className="sky-hub-group-title">{section.heading}</h2>}
              <div className="sky-hub-list">
                {section.pages.map((id) => {
                  const page = SETTINGS_PAGES[id]
                  const description = page.description || HUB_DESCRIPTION[id]
                  const href = homeRowHref(id, page.href)
                  const summary = rowSummary(id, data, connections, paymentsSummary)
                  return (
                    <a
                      key={id}
                      href={href}
                      className="sky-list-row sky-hub-row"
                      data-quiet={section.quiet || undefined}
                      onClick={(event) => inPlace(event, () => navigate(href))}
                    >
                      <span
                        className="sky-set-icon-badge sky-hub-row-icon"
                        data-tone={SECTION_TONE[id]}
                        aria-hidden="true"
                      >
                        <SettingsSectionIcon section={id} size={18} className="" />
                      </span>
                      <span className="sky-hub-copy">
                        <strong className="sky-list-label">{page.label}</strong>
                        {description && <small>{description}</small>}
                      </span>
                      {(summary.primary || summary.secondary) && (
                        <span className="sky-hub-val">
                          {summary.primary && (
                            <span className={summary.isListValue ? 'sky-list-value' : 'sky-hub-val-primary'}>
                              {summary.primary}
                            </span>
                          )}
                          {summary.secondary && <small className="sky-hub-val-sub">{summary.secondary}</small>}
                        </span>
                      )}
                      <ModelIcon name="right" />
                    </a>
                  )
                })}
              </div>
            </section>
          ))}
        </div>
      </div>
    </div>
  )
}
