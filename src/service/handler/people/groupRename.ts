import { readFile } from 'node:fs/promises'
import * as path from 'node:path'
import { isMap, isScalar, isSeq, parseDocument } from 'yaml'
import { canvasIssue, canvasLinks, CanvasSchema, mapCanvas, type Canvas } from '#shared/models/Canvas/mod.ts'
import { groupKey } from '#shared/models/Group/names.ts'
import type MarkdownStore from '#shared/models/Markdown/Store/mod.ts'
import splitYamlMarkdown from '#shared/models/Markdown/util/splitYamlMarkdown.ts'
import { documentsOf } from '../vocabulary/mod.ts'
import { ProfileError } from './types.ts'

export interface GroupEdit {
  raw: string
  contents: string
  label: string
}

function renameLink(ref: string, oldName: string, name: string) {
  return ref.startsWith('groups/') && groupKey(ref.slice(7)) === groupKey(oldName) ? 'groups/' + name : ref
}

export function renameCanvasLinks(canvas: Canvas, oldName: string, name: string) {
  const next = mapCanvas(canvas, (ref) => renameLink(ref, oldName, name))
  if (!CanvasSchema.safeParse(next).success)
    throw new ProfileError('“' + name + '” would break a canvas link. Choose a different group name.', 409)
  return next
}

// Replace only the scalar values that are links. In particular, leave reasons,
// labels, prose, comments and all other fields in linked documents alone.
function patchLinks(raw: string, label: string, oldName: string, name: string) {
  const { yaml } = splitYamlMarkdown(raw)
  const doc = parseDocument(yaml)
  const problem = (message: string) =>
    new ProfileError('Cannot rename “' + oldName + '”. ' + message + ' Check “' + label + '” and try again.', 409)
  if (!yaml || doc.errors.length || !isMap(doc.contents)) throw problem('The frontmatter could not be read.')
  const edits: { start: number; end: number; text: string }[] = []
  const replace = (node: unknown, compact = false) => {
    if (!isScalar(node) || !node.range || typeof node.value !== 'string') return
    const values = compact ? node.value.split(';') : [node.value]
    const next = values.map((value) => renameLink(value.trim(), oldName, name))
    if (!next.some((ref, i) => ref !== values[i].trim())) return
    const [start, end] = node.range
    edits.push({ start, end, text: JSON.stringify(compact && name.includes(';') ? next : next.join('; ')) })
  }
  const rel = doc.get('rel', true)
  if (isSeq(rel)) for (const item of rel.items) replace(isMap(item) ? item.get('ref', true) : item)
  else replace(rel, true)
  const canvas = doc.get('canvas', true)
  if (isMap(canvas)) {
    for (const [key, fields] of [
      ['connections', ['from', 'to']],
      ['positions', ['node']],
    ] as const) {
      const items = canvas.get(key, true)
      if (isSeq(items))
        for (const item of items.items)
          if (isMap(item)) {
            for (const field of fields) replace(item.get(field, true))
          }
    }
  }
  if (!edits.length) return raw
  const offset = raw.indexOf(yaml)
  for (const { start, end, text } of edits.sort((a, b) => b.start - a.start))
    raw = raw.slice(0, offset + start) + text + raw.slice(offset + end)
  const updated = parseDocument(splitYamlMarkdown(raw).yaml)
  if (updated.errors.length) throw problem('The link could not be updated safely.')
  const diagram = CanvasSchema.safeParse(updated.toJS().canvas)
  if (!diagram.success && CanvasSchema.safeParse(doc.toJS().canvas).success)
    throw problem('The new name would break a canvas link.')
  if (diagram.success) {
    const issue = canvasIssue(diagram.data)
    if (issue) throw problem(issue)
  }
  return raw
}

/** A member or the group's own file can also link to this group. Merge both
 * edits before any writes so a second update cannot restore the original. */
export async function includeGroupLinks(
  store: MarkdownStore,
  base: string,
  oldName: string,
  name: string,
  edits: Map<string, GroupEdit>,
  safeFile: (file: string) => Promise<void>,
) {
  const matches = (ref: string) => renameLink(ref, oldName, name) !== ref
  for (const { path: label, doc } of documentsOf(store, base)) {
    if (!doc.yaml.rel && !doc.yaml.canvas) continue
    if (!(doc.yaml.rel && [...doc.rel].some(matches)) && !canvasLinks(doc.yaml.canvas).some(matches)) continue
    const file = path.resolve(base, label)
    const pending = edits.get(file)
    await safeFile(file)
    const raw =
      pending?.raw ??
      (await readFile(file, 'utf8').catch(() => {
        throw new ProfileError('Could not read “' + label + '” to update its link. Check the file and try again.', 409)
      }))
    const contents = patchLinks(pending?.contents ?? raw, label, oldName, name)
    if (contents !== raw) edits.set(file, { raw, contents, label: pending?.label ?? label })
  }
}
