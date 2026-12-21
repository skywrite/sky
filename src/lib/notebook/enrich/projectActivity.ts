import { readFile, realpath } from 'node:fs/promises'
import * as path from 'node:path'
import Document from '#shared/models/Markdown/Document/mod.ts'
import { configured, layoutByPattern } from '#shared/nbfs/layout/mod.ts'
import { type PlainDate, PlainDateTime } from '#universal/dates/nbdt/mod.ts'
import { corpusMediumOf } from './corpus.ts'
import { type ActivityTime, parseActivityTime } from './projectHistory.ts'
import type { ProjectActivity } from './projectRel.ts'

function activityTime(doc: Document, date: PlainDate, file: string): ActivityTime {
  const when = doc.yaml.when ?? doc.yaml.time
  if (when != null && typeof when !== 'string') throw new Error('Check the activity time in the frontmatter.')
  if (typeof when === 'string' && when.trim()) {
    const value = when.trim()
    return parseActivityTime(/^\d{1,2}:/.test(value) ? date.ymd + ' ' + value : value)
  }
  const name = path.basename(file)
  const clock = /^(\d\d)-([0-5]\d)_/.exec(name) ?? /^\d{4}-\d{2}-\d{2}_(\d\d)([0-5]\d)\d\d_/.exec(name)
  return clock ? new PlainDateTime(clock[1] + ':' + clock[2], date) : date
}

/** Only activity markdown enters the model. Keep notebook metadata, links and attachment contents local. */
export async function readProjectActivity(
  config: { DIR_BASE: string; DIR_TIME: string; NBFS_LAYOUT: string },
  file: string,
): Promise<ProjectActivity> {
  const source = await realpath(path.resolve(config.DIR_BASE, file))
  const relative = path.relative(await realpath(config.DIR_TIME), source)
  const layout = layoutByPattern(config.NBFS_LAYOUT) ?? configured
  const info = layout.parseTimePath(path.join('time', relative))
  if (relative.startsWith('..' + path.sep) || info?.kind !== 'day' || path.extname(source) !== '.md') {
    throw new Error('Choose a Markdown activity in a notebook day folder.')
  }
  const doc = Document.fromMarkdown(await readFile(source, 'utf8'))
  if (doc.yamlError) throw new Error('Fix the invalid YAML frontmatter and retry.')
  const text = (key: string) => (typeof doc.yaml[key] === 'string' ? doc.yaml[key].trim() || undefined : undefined)
  const activity: ProjectActivity = {
    at: activityTime(doc, info.date, source),
    body: doc.markdown,
    existing: doc.relationships,
  }
  const kind = relative.split(path.sep).at(-2)
  if (kind === 'messages') {
    activity.medium = corpusMediumOf(text('medium') ?? '')
    activity.conversation = text('to') ?? text('from')
  } else if (kind === 'meetings') {
    activity.medium = 'meeting'
    activity.conversation = text('who')
  } else if (kind === 'videos') {
    activity.medium = 'video'
    activity.conversation = text('from')
  } else if (kind === 'recaps') {
    activity.medium = 'recap'
    activity.conversation = text('app')
  }
  return activity
}
