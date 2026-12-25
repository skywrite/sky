import { mkdir, writeFile } from 'node:fs/promises'
import * as path from 'node:path'
import type * as Config from '#config'
import { atomicWrite, readOptional, withLock } from '#lib/outbox/files.ts'
import { workstreamStoragePaths } from '#lib/workstreams/storagePaths.ts'
import { type AutomationFileEntry, loadAutomationDir } from '#shared/models/Automation/loadAutomationDir.ts'
import { PlainDate } from '#universal/dates/nbdt/mod.ts'

export const WAITING_COMMAND = 'waiting:check'
const NAME = 'waiting-on'

/** What the owner starts with. They change these words in the automation, by hand or with their agent. */
export const WAITING_RULES = `Keep track of what other people owe me.

Add what I asked someone for, and what someone promised me. Check it off when it arrives, or when I no longer need it.

Leave out small talk, group chores, and things that only mattered that day.

Something without a date has gone quiet when there is no word:

- for two working days after I asked a question
- for a week after someone made a promise

Let small things go after two weeks without word.
`

const charter = (today: string) => `---
created: ${today}
updated: ${today}
kind: system
run: ${WAITING_COMMAND}
every: 1h
status: active
---

${WAITING_RULES}`

type Paths = Pick<typeof Config, 'DIR_AUTOMATIONS' | 'DIR_STATE' | 'DIR_BASE'>

const checksWaiting = ({ automation }: AutomationFileEntry) =>
  automation.commands.some(({ run }) => run === WAITING_COMMAND)

export interface WaitingAutomation {
  name: string
  /** The owner's rules for the list, in their own words */
  rules: string
  active: boolean
}

/** The automation that keeps the list. A renamed one keeps its own words, schedule and pause switch. */
export async function readWaitingAutomation(config: Paths, name?: string): Promise<WaitingAutomation | null> {
  const { byName } = await loadAutomationDir(config.DIR_AUTOMATIONS, [workstreamStoragePaths(config).automationsDir])
  const entry = name ? byName.get(name) : [...byName.values()].find(checksWaiting)
  if (!entry || !checksWaiting(entry)) return null
  const { automation } = entry
  return {
    name: automation.name,
    rules: automation.brief.trim() || WAITING_RULES.trim(),
    active: automation.isRunnable(PlainDate.today()),
  }
}

/**
 * Puts the automation in the notebook the first time the owner opens Waiting On. After that the file is theirs:
 * one they paused stays paused, and one they deleted stays deleted.
 */
export async function installWaitingAutomation(config: Paths): Promise<void> {
  const { automationsDir, stateDir } = workstreamStoragePaths(config)
  const marker = path.join(config.DIR_STATE, 'waiting-on', 'automation-installed')
  if (await readOptional(marker)) return
  // The Automations editor takes the same lock, so neither replaces what the other just created.
  await withLock(path.join(stateDir, 'storage.lock'), async () => {
    if (await readOptional(marker)) return
    const { byName, errors } = await loadAutomationDir(config.DIR_AUTOMATIONS, [automationsDir])
    const taken = byName.has(NAME) || errors.some((error) => path.basename(error.path, '.md') === NAME)
    const today = PlainDate.today().ymd
    if (!taken && ![...byName.values()].some(checksWaiting)) {
      await mkdir(config.DIR_AUTOMATIONS, { recursive: true })
      await writeFile(path.join(config.DIR_AUTOMATIONS, `${NAME}.md`), charter(today), { flag: 'wx', mode: 0o600 })
    }
    await atomicWrite(marker, today)
  })
}
