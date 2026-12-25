import { isMap, parseDocument } from 'yaml'
import { hash } from '#lib/outbox/files.ts'
import { canvasRefs, canvasIssue, emptyCanvas, mapCanvas, type Canvas } from '#shared/models/Canvas/mod.ts'
import { groupCanvas, profileRefs } from '#shared/models/Group/canvas.ts'
import { groupKey, groupNames } from '#shared/models/Group/names.ts'
import splitYamlMarkdown from '#shared/models/Markdown/util/splitYamlMarkdown.ts'
import { ProfileError, type ProfileSummary } from './types.ts'

/** A change to the group document or to membership invalidates an open canvas. Other profile edits can merge. */
export function canvasState(
  name: string,
  members: ProfileSummary[],
  raw: string | undefined,
  people: ProfileSummary[],
) {
  const roster = members.map((p) => [p.id, p.name, ...p.aliases]).sort(([a], [b]) => a.localeCompare(b))
  const revision = hash(JSON.stringify([name, roster, raw]))
  if (raw === undefined) return { revision, canvas: emptyCanvas() }
  const split = splitYamlMarkdown(raw)
  const yaml = parseDocument(split.yaml)
  const invalid = (reason: string) => ({
    revision,
    canvas: emptyCanvas(),
    canvasError: reason + ' Check the group file before editing its canvas.',
  })
  if (yaml.errors.length || !isMap(yaml.contents)) return invalid('The group frontmatter has changed.')
  const fields = yaml.toJS()
  if (groupKey(groupNames(fields.name)[0] ?? '') !== groupKey(name))
    return invalid('The group name or frontmatter has changed.')
  const refs = profileRefs(people)
  const byPath = new Map(people.map((p) => [p.id, p]))
  const result = groupCanvas(fields.canvas, (id) => {
    const p = byPath.get(id)
    return p && refs.nameFor(p)
  })
  if (!result.canvas) return invalid(result.issue!)
  const issue = canvasIssue(mapCanvas(result.canvas, (value) => refs.resolve(value) ?? value))
  if (issue) return invalid(issue)
  return { revision, canvas: result.canvas, legacyCanvas: result.legacy }
}

export function storedCanvas(canvas: Canvas) {
  return {
    ...(canvas.connections.length && { connections: canvas.connections }),
    ...(canvas.positions.length && { positions: canvas.positions }),
  }
}

export function patchCanvas(raw: string, canvas: Canvas | undefined, date: string, newName?: string): string {
  const split = splitYamlMarkdown(raw)
  const yaml = parseDocument(split.yaml)
  if (newName) yaml.set('name', newName)
  if (canvas) {
    const next = storedCanvas(canvas)
    if (Object.keys(next).length) yaml.set('canvas', next)
    else yaml.delete('canvas')
  }
  yaml.set('updated', date)
  const gap = raw.slice(0, raw.length - split.markdown.length).match(/\n*$/)?.[0] || '\n'
  return '---\n' + yaml.toString() + '---' + gap + split.markdown
}

export function validateCanvas(canvas: Canvas, people: ProfileSummary[]) {
  const refs = profileRefs(people)
  for (const name of canvasRefs(canvas)) {
    if (refs.resolve(name) === null)
      throw new ProfileError(
        '“' + name + '” matches multiple profiles. Use a unique name or alias for that connection or position.',
      )
  }
  const issue = canvasIssue(mapCanvas(canvas, (name) => refs.resolve(name) ?? name))
  if (issue) throw new ProfileError(issue)
}
