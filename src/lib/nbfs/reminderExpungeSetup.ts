import { mkdir, writeFile } from 'node:fs/promises'
import * as path from 'node:path'
import { readJson, withProcessLock, writeJson } from '#lib/jobs/files.ts'
import { loadAutomationDir } from '#shared/models/Automation/loadAutomationDir.ts'

export const REMINDER_EXPUNGE_NAME = 'reminder-expunge'
export const REMINDER_EXPUNGE_COMMAND = 'day:reminders:expunge'

interface ReminderAutomationMarker {
  installedAt: string
}

export function reminderExpungeCharter(today: string): string {
  return `---
created: ${today}
updated: ${today}
kind: system
run: ${REMINDER_EXPUNGE_COMMAND}
every: 1h
status: active
---

Expunge stale reminders after their grace period during active daytime hours.

Runs hourly when the system day matches the active notebook day, you are active at the computer, and at least six hours have passed since your active day began. Never removes reminders overnight, while idle, or before the grace window ends.
`
}

/**
 * Install the `reminder-expunge` system automation charter once when reminder expiry is enabled.
 *
 * Idempotent: preserves any existing charter (including pause or schedule edits), and tracks
 * prior installation in state so a charter deliberately deleted by the user is not recreated
 * on boot unless `force` is passed (e.g. when re-enabling expiry in Settings).
 */
export async function ensureReminderExpungeAutomation(
  automationsDir: string,
  stateRoot: string,
  today: string,
  options: { force?: boolean; additionalDirs?: string[] } = {},
): Promise<{ created: boolean; name: string }> {
  const dir = path.join(stateRoot, 'reminders')
  const lockPath = path.join(dir, 'automation.lock')
  const markerPath = path.join(dir, 'automation.json')

  return withProcessLock(lockPath, async () => {
    const { byName, errors } = await loadAutomationDir(automationsDir, options.additionalDirs)
    const existing = [...byName.values()].find(({ automation }) =>
      automation.commands.some((step) => step.run === REMINDER_EXPUNGE_COMMAND),
    )
    if (existing) {
      if (!(await readJson<ReminderAutomationMarker>(markerPath))) {
        await writeJson(markerPath, { installedAt: today } satisfies ReminderAutomationMarker, 2)
      }
      return { created: false, name: existing.automation.name }
    }

    if (byName.has(REMINDER_EXPUNGE_NAME)) {
      return { created: false, name: REMINDER_EXPUNGE_NAME }
    }
    if (errors.some((error) => path.basename(error.path, '.md') === REMINDER_EXPUNGE_NAME)) {
      return { created: false, name: REMINDER_EXPUNGE_NAME }
    }

    if (!options.force) {
      const marker = await readJson<ReminderAutomationMarker>(markerPath)
      if (marker) return { created: false, name: REMINDER_EXPUNGE_NAME }
    }

    await mkdir(automationsDir, { recursive: true })
    const filePath = path.join(automationsDir, `${REMINDER_EXPUNGE_NAME}.md`)
    try {
      await writeFile(filePath, reminderExpungeCharter(today), { flag: 'wx', mode: 0o600 })
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EEXIST') {
        return { created: false, name: REMINDER_EXPUNGE_NAME }
      }
      throw error
    }

    await writeJson(markerPath, { installedAt: today } satisfies ReminderAutomationMarker, 2)
    return { created: true, name: REMINDER_EXPUNGE_NAME }
  })
}
