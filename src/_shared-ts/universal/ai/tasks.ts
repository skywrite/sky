import { effortLevels, type Effort, type EffortProfile } from './effort.ts'

export const ASTRA_PROFILE = 'default-gpt-6.3-astra'
/** The Opus 5.6 preset that filing is pinned to, and that a chat’s notebook search starts on. */
export const OPUS_PROFILE = 'default-opus-5.6'

/** Settings and runtime model selection share the same task definitions. */
export const SUMMARY_TASKS = [
  {
    id: 'daily-summary',
    label: 'Daily summary',
    description: 'Your day in review',
    instructions: 'Capture the day’s progress, decisions, and open commitments.',
    role: 'reasoning',
    prompt: 'commands/all/summary/prompts/day.prompt.md',
  },
  {
    id: 'meeting-summary',
    label: 'Meeting summary',
    description: 'Notes from a meeting',
    instructions: 'Turn a conversation into decisions, actions, and open questions.',
    role: 'reasoning',
    prompt: 'commands/all/audio/transcript/prompts/transcript-summary.prompt.md',
  },
  {
    id: 'weekly-summary',
    label: 'Weekly summary',
    description: 'The week in perspective',
    instructions: 'Bring the week’s progress and recurring themes together.',
    role: 'frontier',
    prompt: 'commands/all/summary/prompts/week.prompt.md',
  },
] as const

const DECISION_TASKS = [
  {
    id: 'decision-framing',
    label: 'Decision framing',
    description: 'Clarify options and challenge assumptions',
    instructions: 'Frame the question, weigh tradeoffs and check assumptions that could change your decision.',
    role: 'frontier',
    effort: 'high',
  },
  {
    id: 'decision-research',
    label: 'Decision research',
    description: 'Find evidence and ask follow-up questions',
    instructions:
      'Search your notebook, find decisions and ask what to check next. Frontier gives the final assessment separately.',
    role: 'frontier',
    effort: 'medium',
  },
] as const
export type DecisionWizardTask = (typeof DECISION_TASKS)[number]['id']

export const TASK_GROUPS = [
  {
    label: 'Summaries',
    tasks: [
      ...SUMMARY_TASKS,
      {
        id: 'chat-summary',
        label: 'Chat title and summary',
        description: 'Name a chat and summarize it when you save and close it',
        instructions:
          'Read the conversation as it developed, including changes of direction, decisions and open questions.',
        role: 'reasoning',
        effort: 'high',
      },
    ],
  },
  {
    label: 'Today',
    tasks: [
      {
        id: 'needs-you',
        label: 'Needs You',
        description: 'Say what each request asks, and find promises you may still owe',
        instructions:
          'Read each waiting message and open project question once and put it in one sentence. Look through new daily summaries for promises.',
        role: 'reasoning',
      },
      {
        id: 'waiting-on',
        label: 'Waiting On',
        description: 'Keep the list of what other people owe you',
        instructions:
          'Read new messages, sent mail and meeting notes once. Add what you asked for or were promised, and check off what arrived.',
        role: 'reasoning',
        effort: 'medium',
        prompt: 'lib/waitingOn/prompts/waiting-on.prompt.md',
      },
      {
        id: 'email-todos',
        label: 'Email to-dos',
        description: 'Word the to-do or reminder for an email you labeled',
        instructions: 'Read the labeled email and its thread once, then put what it asks of you in one line.',
        role: 'reasoning',
        prompt: 'commands/all/google/email/prompts/email-todo.prompt.md',
      },
    ],
  },
  {
    label: 'Chat',
    tasks: [
      {
        id: 'chat-search',
        label: 'Chat notebook search',
        description: 'Find notebook documents for the first message of a chat',
        instructions:
          'Turn the first message into a notebook query. The reply waits for this step, so a faster model starts replies sooner. Voice calls keep their own fast model.',
        role: 'reasoning',
        preset: OPUS_PROFILE,
        prompt: 'commands/all/ai/context/prompts/context-sel.prompt.md',
      },
      {
        id: 'chat-enrichment',
        label: 'Live chat links & tags',
        description: 'Suggest links and tags in the background as a chat progresses',
        instructions: 'Pick links and tags from your notebook vocabulary after each turn without blocking replies.',
        role: 'balanced',
      },
      {
        id: 'chat-enrichment-final',
        label: 'Final chat links & tags',
        description: 'Reconcile links and tags when a chat is saved and closed',
        instructions:
          'Review the full conversation at Save & close and reconcile automatic links and tags while preserving your edits.',
        role: 'reasoning',
      },
      {
        id: 'slide-tweak',
        label: 'Slide & view tweaks',
        description: 'Revise a single slide or kept view in place from a short instruction',
        instructions:
          'Apply the requested edit to the targeted slide or view while preserving untouched slides, data, theme, and imports.',
        role: 'reasoning',
      },
      {
        id: 'slide-review',
        label: 'Slide visual review',
        description: 'Check rendered Sky Slides for overlaps, clipping, and misleading visuals',
        instructions:
          'Inspect each rendered slide image blindly for five-second clarity, visual truthfulness, overlaps, and clipping.',
        role: 'reasoning',
        effort: 'medium',
        prompt: 'lib/views/prompts/slide-review.prompt.md',
      },
    ],
  },
  {
    label: 'Documents',
    tasks: [
      {
        id: 'photo-description',
        label: 'Photo & video descriptions',
        description: 'Describe newly dropped photos and short videos for filenames, captions, and moment titles',
        instructions:
          'Use an image-capable model. It receives resized frames stripped of metadata, confirmed first names (for 1–3 people) when naming with people, and a brief speech excerpt from your File Transcription engine for short videos with audio — never your journal text, filenames, surnames, People profiles, or face vectors.',
        role: 'balanced',
        effort: 'low',
      },
      {
        id: 'moment-tags',
        label: 'Moment tags',
        description: 'Pick tags from your notebook vocabulary for personal moments',
        instructions:
          'Choose existing notebook tags from the moment’s title, date, place, people, note, and photo descriptions.',
        role: 'balanced',
      },
    ],
  },
  { label: 'Decisions', tasks: DECISION_TASKS },
  {
    label: 'Collections and Projects',
    tasks: [
      {
        id: 'collection-discovery',
        label: 'Collection discovery',
        description: 'Check documents against a collection’s purpose',
        instructions: 'Read candidate excerpts and explain each match with a quote from the current document.',
        role: 'balanced',
      },
      {
        id: 'project-builder',
        label: 'Project builder',
        description: 'Research the notebook and draft a project brief',
        instructions: 'Use the project conversation and selected sources to investigate gaps and propose a brief.',
        role: 'reasoning',
      },
    ],
  },
  {
    label: 'Groups',
    tasks: [
      {
        id: 'group-title',
        label: 'Group name',
        description: 'Suggest a name for a new group from its members',
        instructions: 'Look for shared roles, organizations, tags and connections in the selected profiles.',
        role: 'fast',
      },
      {
        id: 'group-connections',
        label: 'Group connections',
        description: 'Suggest family connections on a group canvas',
        instructions: 'Use the group name and family roles from selected profiles to choose a layout.',
        role: 'fast',
      },
    ],
  },
  {
    label: 'Automations',
    tasks: [
      {
        id: 'automation-setup',
        label: 'Automation setup',
        description: 'Turn plain-language requests into validated automation proposals and follow-up questions',
        instructions:
          'Check installed commands, required arguments, available connections, and existing routines. Propose a validated charter or explain unmet requirements directly.',
        role: 'reasoning',
      },
      {
        id: 'automation-run',
        label: 'Automation execution',
        description: 'Run scheduled AI tasks to research permitted sources, judge what stands out, and draft privately',
        instructions:
          'Read only explicitly permitted sources, avoid repeating previously delivered results, stay quiet when nothing stands out, and write only to the private output destination.',
        role: 'reasoning',
        prompt: 'lib/automations/prompts/ai-task.prompt.md',
      },
    ],
  },
  {
    label: 'Agents',
    tasks: [
      {
        id: 'agent-builder',
        label: 'Agent builder',
        description: 'Setup questions and agent brief',
        instructions: 'Ask follow-up questions and turn your answers into a brief for a new agent.',
        role: 'reasoning',
      },
      {
        id: 'agent-identity',
        label: 'Agent identity',
        description: 'Suggest a name and portrait description from the agent brief',
        instructions: 'Design a fictional adult character for the role. The photo is generated separately at creation.',
        role: 'fast',
      },
      {
        id: 'agent-coding',
        label: 'Agent coding',
        description: 'Terminal work with Pi in an agent’s Linux VM',
        instructions:
          'Use Pi to edit files, run builds and verify changes. Choose a supported Anthropic, OpenAI, Gemini or OpenRouter preset.',
        role: 'reasoning',
      },
      {
        id: 'agent-recovery',
        label: 'Agent recovery',
        description: 'Diagnose recurring failures when an agent cannot repair itself',
        instructions:
          'Sky uses its own Pi connection to inspect VM health and select a recovery action. Choose an Anthropic, OpenAI, Gemini or OpenRouter preset supported by Pi.',
        role: 'reasoning',
      },
      {
        id: 'agent-codex',
        label: 'Agent coding with Codex',
        description: 'Coding and migration reviews when the agent uses Codex',
        instructions:
          'Choose a standard OpenAI preset available on your Codex plan. The default is GPT-6.3 Astra at High effort. Enable Codex in the agent’s AI & Shared Models settings on the Mac.',
        role: 'reasoning',
        preset: ASTRA_PROFILE,
      },
      {
        id: 'agent-chat-verification',
        label: 'Agent chat verification',
        description: 'Double-check disputed progress and uncertain answers in agent Chat',
        instructions:
          'Use Pi to inspect current records and authorized folder counts with read-only tools. Choose a supported Anthropic, OpenAI, Gemini or OpenRouter preset.',
        role: 'reasoning',
      },
      {
        id: 'agent-code-review',
        label: 'Agent review replies',
        description: 'Discuss and revise an agent’s proposed Sky change with the owner’s coding harness',
        instructions:
          'Answer the reviewer and verify revisions in a private VM checkout. Choose an Anthropic, OpenAI, Gemini or OpenRouter preset supported by Pi.',
        role: 'reasoning',
      },
      {
        id: 'migration-review',
        label: 'Migration review',
        description: 'Pi’s model for notebook migrations, including when Codex is unavailable',
        instructions:
          'Choose a Pi-compatible preset for reviewing a copy of the notebook. Agents using Codex start with their Agent coding with Codex model.',
        role: 'reasoning',
      },
      {
        id: 'agent-updates',
        label: 'Agent updates',
        description: 'What’s new after an agent updates',
        instructions: 'Read the code an update changed and name what it brought.',
        role: 'reasoning',
      },
      {
        id: 'agent-turn',
        label: 'Agent turns',
        description: 'Chat, Heartbeat, app feedback and reminders',
        instructions: 'Respond to the owner, act on the brief and continue from saved work with the agent’s tools.',
        role: 'reasoning',
        prompt: 'lib/agents/prompts/turn.prompt.md',
      },
      {
        id: 'agent-supervise',
        label: 'Assignment supervision',
        description: 'Supervise an agent assignment turn',
        instructions:
          'Coordinate research, linked folders, terminal missions, broker tools and deliverable submission for an assignment.',
        role: 'reasoning',
        prompt: 'lib/workstreams/prompts/assignment.prompt.md',
      },
      {
        id: 'agent-feedback',
        label: 'Agent feedback',
        description: 'Interpret feedback on agent work and identify which question it answers',
        instructions: 'Distinguish a change to one result, a change to the assignment and a lasting preference.',
        role: 'balanced',
        prompt: 'lib/workstreams/prompts/feedback.prompt.md',
      },
      {
        id: 'agent-request-review',
        label: 'Agent request review',
        description: 'Review outstanding questions and decisions against progress and owner feedback',
        instructions: 'Identify requests that are still useful and cite the evidence for any change.',
        role: 'reasoning',
        prompt: 'lib/workstreams/prompts/review-requests.prompt.md',
      },
      {
        id: 'agent-verify',
        label: 'Assignment verification',
        description: 'Assignment deliverable verification',
        instructions: 'Independently verify that an assignment deliverable satisfies its criteria and cited evidence.',
        role: 'reasoning',
        prompt: 'lib/workstreams/prompts/verify-action.prompt.md',
      },
      {
        id: 'broker-auditor',
        label: 'Activity auditor',
        description: 'Optional hourly activity auditor',
        instructions:
          'Review sampled VM activity logs for unexpected external actions, bypass attempts or monitoring gaps.',
        role: 'reasoning',
      },
    ],
  },
] as const

export type SummaryTask = (typeof SUMMARY_TASKS)[number]
export type ModelTask = (typeof TASK_GROUPS)[number]['tasks'][number]
export const MODEL_TASKS = TASK_GROUPS.flatMap<ModelTask>((group) => group.tasks)
export type TaskId = ModelTask['id']
export const TASK_ROLES = { reasoning: 'Reasoning', balanced: 'Balanced', fast: 'Fast', frontier: 'Frontier' } as const
export type TaskRole = keyof typeof TASK_ROLES
export type TaskAssignment = { kind: 'role'; value: TaskRole } | { kind: 'preset'; value: string }
// Decision profiles answer typed questions. They cannot be substituted for a language preset.
export const AGENT_PRIORITY = {
  id: 'agent-priority',
  label: 'Agent priorities',
  description: 'Choose which assignment the agent should work on next.',
  role: 'default',
} as const
export const MEETING_CATEGORY = {
  id: 'meeting-category',
  label: 'Meeting category',
  description: 'Choose Professional or Personal from the meeting write-up, calendar and attendees.',
  role: 'default',
} as const
export const DECISION_MODEL_TASKS = [AGENT_PRIORITY, MEETING_CATEGORY] as const
export type DecisionTaskId = (typeof DECISION_MODEL_TASKS)[number]['id']
export type TaskAssignments = Partial<Record<TaskId | DecisionTaskId, TaskAssignment>>

export function isTaskAssignment(candidate: unknown): candidate is TaskAssignment {
  if (!candidate || typeof candidate !== 'object' || !('kind' in candidate) || !('value' in candidate)) return false
  if (typeof candidate.value !== 'string' || !candidate.value) return false
  return candidate.kind === 'preset' || (candidate.kind === 'role' && Object.hasOwn(TASK_ROLES, candidate.value))
}

export function assignmentFor(task: ModelTask, saved?: TaskAssignments): TaskAssignment {
  const choice = saved?.[task.id]
  if (isTaskAssignment(choice)) return choice
  return 'preset' in task ? { kind: 'preset', value: task.preset } : { kind: 'role', value: task.role }
}

export function assignedPreset(choice: TaskAssignment, roles: Partial<Record<TaskRole, string>>): string | undefined {
  return choice.kind === 'preset' ? choice.value : roles[choice.value]
}

/** Only the default assignment tunes effort. A different role or an explicit pin keeps its own settings. */
export function taskEffort(task: ModelTask, choice: TaskAssignment, profile?: EffortProfile): Effort | undefined {
  if (!profile || !('effort' in task) || choice.kind !== 'role' || choice.value !== task.role) return
  return effortLevels(profile).includes(task.effort) ? task.effort : undefined
}
