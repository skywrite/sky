/**
 * A photo edited in place keeps its name, so its address does not change and the browser goes on
 * showing the picture it already has. Each edit bumps the photo's revision here. The address
 * builders in `mediaTypes.ts` add it, so the viewer and every thumbnail ask for the picture again.
 */

const revisions = new Map<string, number>()
const listeners = new Set<() => void>()
let edits = 0

/** One photo wherever it is shown: the folder its document sits in, then the file. */
function photoKey(docPath: string, file: string): string {
  return [...docPath.split('/').slice(0, -1), ...file.split('/')].filter((part) => part.length > 0).join('/')
}

/** How many times this photo has been edited in place during this visit. */
export function mediaRevision(docPath: string, file: string): number {
  return revisions.get(photoKey(docPath, file)) ?? 0
}

export function bumpMediaRevision(docPath: string, file: string): void {
  const key = photoKey(docPath, file)
  const revision = (revisions.get(key) ?? 0) + 1
  revisions.set(key, revision)
  edits += 1
  for (const listener of listeners) listener()
  reloadEmbeddedCopies(key, revision)
}

/**
 * A photo embedded in the text of the open document was placed there by the service, with an
 * address no component rebuilds. Point each such picture at the new revision so it loads again.
 * A document being edited is left alone: its pictures are part of what gets written back.
 */
function reloadEmbeddedCopies(key: string, revision: number): void {
  if (typeof document === 'undefined') return
  const address = `/docs/_api/file/${key}`
  for (const img of document.querySelectorAll<HTMLImageElement>('img[src*="/docs/_api/file/"]')) {
    if (img.closest('[contenteditable="true"]')) continue
    let url: URL
    let shown: string
    try {
      url = new URL(img.src, window.location.href)
      shown = decodeURIComponent(url.pathname)
    } catch {
      continue
    }
    if (shown !== address) continue
    url.searchParams.set('v', String(revision))
    img.src = `${url.pathname}${url.search}`
  }
}

/** Every in-place edit so far; it changes exactly when some photo's revision does. */
export function mediaEditCount(): number {
  return edits
}

export function subscribeToMediaRevisions(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}
