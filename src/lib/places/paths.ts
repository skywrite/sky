import * as path from 'node:path'
import { createDayFile } from '#lib/nbfs/createDayFile.ts'
import { slugify } from '#lib/string/mod.ts'
import { buildPlacePath, cityPath, type PlaceDocument } from '#shared/models/Place/mod.ts'

/** Places use geographic, name-based identities rather than capture timestamps. */
export function placeCreationPath(
  place: Pick<PlaceDocument, 'name' | 'kind' | 'location' | 'type' | 'parent'>,
): string {
  const slug = (value: string) => slugify(value, { preserveCase: true }).slice(0, 100)
  const location = place.location
  const parent = place.parent?.slice('places/'.length)
  if (place.kind === 'city' && parent) return cityPath(parent, slug(place.name) || 'Place')
  const directory =
    place.kind === 'venue' && location?.country
      ? buildPlacePath(location, place.type).split('/').filter(Boolean).map(slug).filter(Boolean).join('/')
      : [parent, place.kind === 'venue' ? slug(place.type) : ''].filter(Boolean).join('/')
  return [directory, slug(place.name) || 'Place'].filter(Boolean).join('/')
}

/** Same-named venues in different neighborhoods can now share a directory. Claim each filename atomically. */
export async function createVenueFile(locationsDir: string, venue: PlaceDocument) {
  const base = path.join(locationsDir, venue.toFilePath())
  const markdown = venue.toMarkdown()
  for (let suffix = 1; ; suffix++) {
    const file = `${base}${suffix === 1 ? '' : `-${suffix}`}.md`
    if (await createDayFile(file, markdown)) return { file, line: markdown.split('\n').length }
  }
}
