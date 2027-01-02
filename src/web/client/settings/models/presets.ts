import { effectiveEffort, effortLabel, effortLevels, hasCustomEffort, presetEffort } from '#universal/ai/effort.ts'
import { prettyModel } from '#universal/ai/modelName.ts'
import type { TaskId } from '#universal/ai/tasks.ts'
import type { ToolAssignment, ToolRole } from '#universal/ai/toolAssignments.ts'
import type { ProfileRow } from '../settings.tsx'
import type { ModelIconName } from './ModelIcon.tsx'

export const taskIcon: Record<TaskId, ModelIconName> = {
  'daily-summary': 'sun',
  'meeting-summary': 'notes',
  'weekly-summary': 'calendar',
  'chat-summary': 'chat',
  'chat-search': 'search',
  'chat-enrichment': 'layers',
  'chat-enrichment-final': 'thinking',
  'slide-tweak': 'layers',
  'slide-review': 'vision',
  'photo-description': 'vision',
  'moment-tags': 'layers',
  'decision-framing': 'decision',
  'decision-research': 'search',
  'collection-discovery': 'search',
  'project-builder': 'chat',
  'group-title': 'layers',
  'group-connections': 'decision',
  'agent-builder': 'chat',
  'automation-setup': 'clock',
  'automation-run': 'thinking',
  'agent-identity': 'notes',
  'agent-coding': 'laptop',
  'agent-recovery': 'laptop',
  'agent-codex': 'laptop',
  'agent-code-review': 'laptop',
  'migration-review': 'search',
  'agent-updates': 'laptop',
  'agent-turn': 'chat',
  'agent-chat-verification': 'laptop',
  'agent-supervise': 'tasks',
  'agent-verify': 'decision',
  'agent-feedback': 'decision',
  'agent-request-review': 'decision',
  'broker-auditor': 'search',
  'needs-you': 'sun',
  'waiting-on': 'clock',
  'email-todos': 'tasks',
}

export const toolMethods = {
  parent: {
    label: 'Use chat model',
    icon: 'chat',
    hint: 'Match the current chat’s model and effort, even when you switch models.',
  },
  role: {
    label: 'Follow a role',
    icon: 'assignments',
    hint: 'Follow changes to this role’s model and effort in Assignments.',
  },
  preset: { label: 'Custom', icon: 'pin', hint: 'Choose a preset and adjust effort for this tool only.' },
} as const

export function toolPreset(
  choice: ToolAssignment,
  roles: Partial<Record<ToolRole, string>>,
  profiles: Map<string, ProfileRow>,
) {
  if (choice.kind === 'parent') return
  const name = choice.kind === 'role' ? roles[choice.value] : choice.value
  return name ? profiles.get(name) : undefined
}

const roles: Record<string, { icon: ModelIconName; example: string }> = {
  chat: { icon: 'chat', example: 'The starting model for a new conversation. Each chat can choose its own.' },
  frontier: { icon: 'frontier', example: 'Weekly check-ins and complex analysis' },
  reasoning: { icon: 'thinking', example: 'Planning and in-depth reasoning' },
  fast: { icon: 'quick', example: 'Short labels, titles, and summaries' },
  balanced: { icon: 'balanced', example: 'Linking notes and organizing information' },
  vision: { icon: 'vision', example: 'Reading images and screenshots' },
}

export const roleInfo = (role: string) => roles[role] ?? { icon: 'layers' as const, example: '' }
export const roleLabel = (label: string) => (label === 'Chat' ? 'New Chats' : label)

export function presetUses(profile: ProfileRow, exceptRole?: string): string[] {
  return [
    ...profile.roles.filter((role) => role !== exceptRole).map(roleLabel),
    ...(profile.tasks ?? []),
    ...(profile.tools ?? []),
  ]
}

export function serviceTier(profile: ProfileRow): string {
  const tier = profile.options?.serviceTier
  return typeof tier === 'string' ? tier.charAt(0).toUpperCase() + tier.slice(1) : ''
}

export function presetTitle(profile: ProfileRow): string {
  return profile.builtin || profile.overrides
    ? [prettyModel(profile.model), serviceTier(profile)].filter(Boolean).join(' · ')
    : profile.name
}

export function effortText(profile: ProfileRow, full = false): string {
  if (hasCustomEffort(profile)) return 'Custom effort'
  const level = effectiveEffort(profile)
  return level ? effortLabel(level) + (full ? ' effort' : '') : 'Model default'
}

/** Provider-specific and fixed effort values belong to the advanced options editor. */
export function editableEffort(profile: ProfileRow) {
  return hasCustomEffort(profile) || effortLevels(profile).length < 2 ? undefined : presetEffort(profile)
}
