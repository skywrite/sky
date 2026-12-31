import { homedir } from 'node:os'
import * as path from 'node:path'
import { isSlackFileUrl } from '#commands/all/slack/read/lib/slackImages.ts'
import { resolveFilePath } from '#commands/lib/chat/fileTools.ts'
import { dayPlaceOf } from '#lib/made/place.ts'
import { FILE_DAY } from '#shared/nbfs/layout/types.ts'
import parseTimePath from '#shared/nbfs/parseTimePath.ts'
import { toTimeRef } from '#shared/nbfs/timeRef.ts'

export interface ToolFilePath {
  absolute: string
  label: string
  date?: string
}

function stringField(value: unknown, key: string): string | undefined {
  if (!value || typeof value !== 'object') return undefined
  const field = (value as Record<string, unknown>)[key]
  return typeof field === 'string' && field.trim() ? field : undefined
}

export function toolFilePath(
  tool: string,
  input: unknown,
  output: unknown,
  baseDir: string,
  attachmentsRoot?: string,
): ToolFilePath | undefined {
  if (tool !== 'read_file' && tool !== 'list_directory') return undefined
  const resolved = stringField(output, 'path')
  const given = resolved ?? stringField(input, 'path')
  if (!given) return undefined
  if (tool === 'read_file') {
    const slackName = stringField((output as { slack?: unknown } | undefined)?.slack, 'name')
    if (resolved && slackName) return { absolute: resolved, label: slackName }
    if (!resolved && given.startsWith('https://') && isSlackFileUrl(given)) return undefined
    const owner = stringField(output, 'sourceDocument') ?? stringField(input, 'document')
    if (typeof owner === 'string') {
      if (!resolved) return undefined
      const day = parseTimePath(owner)
      return {
        absolute: resolved,
        label: path.basename(resolved),
        ...(day?.kind === 'day' ? { date: day.date.ymd } : {}),
      }
    }
    // A contextual miss or a list of versions has no single filesystem path to show in the tooltip.
    if (
      !resolved &&
      (given.startsWith('/chat/files/') ||
        (output && typeof output === 'object' && ('matches' in output || 'checkedPaths' in output)))
    )
      return undefined
  }
  // Web chat resolves file tool inputs from the user's home. A completed read can report a resolved attachment instead.
  const absolute = resolveFilePath(given, homedir())
  if (attachmentsRoot) {
    const mediaPath = path.relative(path.dirname(attachmentsRoot), absolute)
    const [root] = mediaPath.split(path.sep)
    if (root === path.basename(attachmentsRoot)) {
      // A child of a listed folder has the same capture day, even when the listing is of the day itself.
      const place = dayPlaceOf(tool === 'list_directory' ? path.join(absolute, FILE_DAY) : absolute, attachmentsRoot)
      if (place) {
        const label = tool === 'list_directory' && !place.folder ? root : path.basename(absolute)
        return { absolute, label, date: place.day }
      }
      return { absolute, label: mediaPath }
    }
    if (root === 'files') return { absolute, label: mediaPath }
  }
  const relative = path.relative(baseDir, absolute)
  if (relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
    return { absolute, label: absolute }
  }
  if (relative.startsWith(`time${path.sep}`)) {
    try {
      // A listing can target the day directory itself. Probe a child so the same parser handles it and deeper folders.
      const probe = tool === 'list_directory' ? path.join(relative, FILE_DAY) : relative
      const [date] = toTimeRef(probe).split('/')
      return { absolute, label: path.basename(absolute), date }
    } catch {
      // A week, month, or year path has no single day.
    }
  }
  return { absolute, label: relative || '.' }
}
