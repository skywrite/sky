import { createHash, randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import * as path from 'node:path'
import { withLock } from '#lib/outbox/files.ts'
import { DIR_SKY_LOCAL } from '#shared/config/roots.ts'
import type { FaceRecognitionModelId } from '#shared/config/types.ts'
import { instantNow } from '#universal/dates/nbdt/mod.ts'
import type { NormalizedFaceBox } from './scrfd.ts'

/** Confirmed face vector kept strictly host-local under DIR_SKY_LOCAL (never synced into notebook YAML). */
export interface FaceExample {
  id: string
  modelId: FaceRecognitionModelId
  personName: string
  personPath?: string
  embedding: number[]
  sourceDoc: string
  sourceFile: string
  fileDigest: string
  box: NormalizedFaceBox
  createdAt: string
}

/** Records an unconfirmed auto-tag so the UI can show "Recognized by Sky" while YAML stays plain `rel:`. */
export interface PendingAutoTag {
  id: string
  modelId: FaceRecognitionModelId
  docPath: string
  file: string
  fileDigest: string
  personName: string
  personPath?: string
  boxKey: string
  createdAt: string
}

/** Suppresses a rejected or corrected pairing for a specific image and face region. */
export interface RejectedPairing {
  fileDigest: string
  boxKey: string
  personKey: string
  createdAt: string
}

/** Marks a detected background/stranger face region as ignored for this specific image. */
export interface IgnoredFaceRegion {
  fileDigest: string
  boxKey: string
  createdAt: string
}

interface FaceStoreData {
  version: 1
  examples: FaceExample[]
  autoTags: PendingAutoTag[]
  rejections: RejectedPairing[]
  ignored: IgnoredFaceRegion[]
}

export type FaceMatchDecision =
  | {
      kind: 'auto'
      personName: string
      personPath?: string
      similarity: number
      confirmedPhotos: number
    }
  | {
      kind: 'tentative'
      personName: string
      personPath?: string
      similarity: number
      confirmedPhotos: number
    }
  | {
      kind: 'unnamed'
      similarity: number
    }

export const FACE_MATCH_THRESHOLDS = {
  /** Minimum similarity for a high-confidence automatic tag (requires >= 2 distinct confirmed photos). */
  autoMinBest: 0.48,
  /** Second distinct confirmed photo must also agree at least this strongly. */
  autoMinSecondPhoto: 0.38,
  /** Minimum separation over the runner-up person for an automatic tag. */
  autoMinMargin: 0.1,
  /** Minimum distinct source photos required before automatic tagging activates for a person. */
  autoMinDistinctPhotos: 2,
  /** Minimum similarity to show a private "Is this <Name>?" suggestion. */
  tentativeMin: 0.36,
} as const

export function personIdentityKey(personName: string, personPath?: string): string {
  return (personPath?.trim() || personName.trim()).toLowerCase()
}

export function faceBoxKey(box: NormalizedFaceBox): string {
  const q = (v: number) => Math.round(v * 20)
  return `${q(box.x)}:${q(box.y)}:${q(box.w)}:${q(box.h)}`
}

export function cosineSimilarity(a: readonly number[], b: readonly number[]): number {
  if (a.length === 0 || a.length !== b.length) return 0
  let dot = 0
  let na = 0
  let nb = 0
  for (let i = 0; i < a.length; i++) {
    const va = a[i]!
    const vb = b[i]!
    dot += va * vb
    na += va * va
    nb += vb * vb
  }
  const denom = Math.sqrt(na) * Math.sqrt(nb)
  return denom > 0 ? dot / denom : 0
}

/**
 * Match a single detected face embedding against confirmed host-local examples for the active model.
 * Groups scores per person and counts distinct source photos (`fileDigest`) so duplicates of one
 * photo never inflate confidence.
 */
export function matchFaceEmbedding(
  embedding: readonly number[],
  examples: readonly FaceExample[],
  options: {
    modelId: FaceRecognitionModelId
    fileDigest?: string
    boxKey?: string
    rejections?: readonly RejectedPairing[]
  },
): FaceMatchDecision {
  const rejected = new Set(
    (options.rejections ?? [])
      .filter((r) => r.fileDigest === options.fileDigest && r.boxKey === options.boxKey)
      .map((r) => r.personKey),
  )

  const byPerson = new Map<string, { personName: string; personPath?: string; byPhoto: Map<string, number> }>()

  for (const ex of examples) {
    if (ex.modelId !== options.modelId) continue
    const key = personIdentityKey(ex.personName, ex.personPath)
    if (rejected.has(key)) continue
    const sim = cosineSimilarity(embedding, ex.embedding)
    let bucket = byPerson.get(key)
    if (!bucket) {
      bucket = { personName: ex.personName, personPath: ex.personPath, byPhoto: new Map() }
      byPerson.set(key, bucket)
    }
    const prev = bucket.byPhoto.get(ex.fileDigest)
    if (prev === undefined || sim > prev) bucket.byPhoto.set(ex.fileDigest, sim)
  }

  const ranked = [...byPerson.values()]
    .map((entry) => {
      const photoScores = [...entry.byPhoto.values()].sort((a, b) => b - a)
      return {
        personName: entry.personName,
        personPath: entry.personPath,
        best: photoScores[0] ?? 0,
        secondPhoto: photoScores[1] ?? 0,
        confirmedPhotos: photoScores.length,
      }
    })
    .sort((a, b) => b.best - a.best)

  const top = ranked[0]
  const runnerUp = ranked[1]
  if (!top) return { kind: 'unnamed', similarity: 0 }

  const margin = top.best - (runnerUp?.best ?? 0)
  if (
    top.confirmedPhotos >= FACE_MATCH_THRESHOLDS.autoMinDistinctPhotos &&
    top.best >= FACE_MATCH_THRESHOLDS.autoMinBest &&
    top.secondPhoto >= FACE_MATCH_THRESHOLDS.autoMinSecondPhoto &&
    margin >= FACE_MATCH_THRESHOLDS.autoMinMargin
  ) {
    return {
      kind: 'auto',
      personName: top.personName,
      personPath: top.personPath,
      similarity: top.best,
      confirmedPhotos: top.confirmedPhotos,
    }
  }

  if (top.best >= FACE_MATCH_THRESHOLDS.tentativeMin) {
    return {
      kind: 'tentative',
      personName: top.personName,
      personPath: top.personPath,
      similarity: top.best,
      confirmedPhotos: top.confirmedPhotos,
    }
  }

  return { kind: 'unnamed', similarity: top.best }
}

/** Expiring in-memory region cache so raw 512-d vectors never leave the Sky host. */
export interface CachedFaceRegion {
  regionId: string
  modelId: FaceRecognitionModelId
  docPath: string
  file: string
  fileDigest: string
  box: NormalizedFaceBox
  boxKey: string
  embedding: number[]
  expiresAtMs: number
}

const REGION_TTL_MS = 30 * 60 * 1000
const MAX_CACHED_REGIONS = 2000

function samePersonForRemoval(
  entryName: string,
  entryPath: string | undefined,
  targetName: string,
  targetPath: string | undefined,
): boolean {
  const key = personIdentityKey(targetName, targetPath)
  if (personIdentityKey(entryName, entryPath) === key) return true
  // Only fall back to name-only matching when at least one side has no canonical personPath,
  // so forgetting one namesake with a distinct personPath never deletes another person's examples.
  if (targetPath && entryPath) return false
  return entryName.trim().toLowerCase() === targetName.trim().toLowerCase()
}

export class LocalFaceStore {
  private readonly dir: string
  private readonly filePath: string
  private readonly lockPath: string
  private readonly regions = new Map<string, CachedFaceRegion>()
  private writeQueue: Promise<void> = Promise.resolve()

  constructor(notebookBaseDir: string, skyLocalDir = DIR_SKY_LOCAL) {
    const hash = createHash('sha256').update(path.resolve(notebookBaseDir)).digest('hex').slice(0, 16)
    this.dir = path.join(skyLocalDir, 'face-recognition', hash)
    this.filePath = path.join(this.dir, 'index.json')
    this.lockPath = path.join(this.dir, 'index.lock')
  }

  private async read(): Promise<FaceStoreData> {
    try {
      const raw = JSON.parse(await readFile(this.filePath, 'utf8')) as Partial<FaceStoreData>
      return {
        version: 1,
        examples: Array.isArray(raw.examples) ? raw.examples : [],
        autoTags: Array.isArray(raw.autoTags) ? raw.autoTags : [],
        rejections: Array.isArray(raw.rejections) ? raw.rejections : [],
        ignored: Array.isArray(raw.ignored) ? raw.ignored : [],
      }
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') {
        return { version: 1, examples: [], autoTags: [], rejections: [], ignored: [] }
      }
      // Never swallow transient I/O or JSON parse errors: returning an empty store here would wipe index.json on next write.
      throw err
    }
  }

  private async write(data: FaceStoreData): Promise<void> {
    await mkdir(this.dir, { recursive: true, mode: 0o700 })
    const partial = `${this.filePath}.${process.pid}.${randomUUID()}.partial`
    try {
      await writeFile(partial, JSON.stringify(data, null, 2), { mode: 0o600 })
      await rename(partial, this.filePath)
    } finally {
      await rm(partial, { force: true }).catch(() => {})
    }
  }

  /** Serialize read-modify-write operations in-process and across processes so concurrent updates never clobber. */
  private mutate<T>(
    fn: (data: FaceStoreData) => Promise<{ value: T; dirty: boolean }> | { value: T; dirty: boolean },
  ): Promise<T> {
    const next = this.writeQueue.then(async () => {
      await mkdir(this.dir, { recursive: true, mode: 0o700 })
      return await withLock(this.lockPath, async () => {
        const data = await this.read()
        const { value, dirty } = await fn(data)
        if (dirty) await this.write(data)
        return value
      })
    })
    this.writeQueue = next.then(
      () => {},
      () => {},
    )
    return next
  }

  private pruneRegions(): void {
    const now = performance.now()
    for (const [id, region] of this.regions) {
      if (region.expiresAtMs <= now) this.regions.delete(id)
    }
    while (this.regions.size > MAX_CACHED_REGIONS) {
      const oldest = this.regions.keys().next().value
      if (!oldest) break
      this.regions.delete(oldest)
    }
  }

  cacheRegion(input: Omit<CachedFaceRegion, 'regionId' | 'boxKey' | 'expiresAtMs'>): CachedFaceRegion {
    this.pruneRegions()
    const region: CachedFaceRegion = {
      ...input,
      regionId: randomUUID(),
      boxKey: faceBoxKey(input.box),
      expiresAtMs: performance.now() + REGION_TTL_MS,
    }
    this.regions.set(region.regionId, region)
    if (this.regions.size > MAX_CACHED_REGIONS) this.pruneRegions()
    return region
  }

  getCachedRegion(regionId: string): CachedFaceRegion | null {
    this.pruneRegions()
    return this.regions.get(regionId) ?? null
  }

  /** Load a single read-only snapshot so batch face matching reads `index.json` once per photo. */
  async snapshot(): Promise<FaceStoreData> {
    return await this.read()
  }

  confirmedExampleFromSnapshot(
    data: FaceStoreData,
    fileDigest: string,
    boxKey: string,
    modelId: FaceRecognitionModelId,
  ): { example: FaceExample; confirmedPhotos: number } | null {
    const match = data.examples.find(
      (ex) => ex.modelId === modelId && ex.fileDigest === fileDigest && faceBoxKey(ex.box) === boxKey,
    )
    if (!match) return null
    const key = personIdentityKey(match.personName, match.personPath)
    const digests = new Set(
      data.examples
        .filter((ex) => ex.modelId === modelId && personIdentityKey(ex.personName, ex.personPath) === key)
        .map((ex) => ex.fileDigest),
    )
    return { example: match, confirmedPhotos: digests.size }
  }

  matchFromSnapshot(
    data: FaceStoreData,
    embedding: readonly number[],
    options: { modelId: FaceRecognitionModelId; fileDigest: string; boxKey: string },
  ): FaceMatchDecision {
    return matchFaceEmbedding(embedding, data.examples, { ...options, rejections: data.rejections })
  }

  async summary(): Promise<{ totalExamples: number; peopleCount: number; byPerson: Record<string, number> }> {
    const data = await this.read()
    const byPerson: Record<string, number> = {}
    for (const ex of data.examples) {
      byPerson[ex.personName] = (byPerson[ex.personName] ?? 0) + 1
    }
    return {
      totalExamples: data.examples.length,
      peopleCount: Object.keys(byPerson).length,
      byPerson,
    }
  }

  async examplesForPerson(personName: string, personPath?: string): Promise<number> {
    const data = await this.read()
    return data.examples.filter((ex) => samePersonForRemoval(ex.personName, ex.personPath, personName, personPath))
      .length
  }

  async match(
    embedding: readonly number[],
    options: { modelId: FaceRecognitionModelId; fileDigest: string; boxKey: string },
  ): Promise<FaceMatchDecision> {
    const data = await this.read()
    return this.matchFromSnapshot(data, embedding, options)
  }

  async recordAutoTag(input: Omit<PendingAutoTag, 'id' | 'createdAt'>): Promise<PendingAutoTag> {
    return await this.mutate((data) => {
      const existing = data.autoTags.find(
        (t) =>
          t.docPath === input.docPath &&
          t.file === input.file &&
          t.boxKey === input.boxKey &&
          t.modelId === input.modelId,
      )
      if (existing) return { value: existing, dirty: false }
      const tag: PendingAutoTag = { ...input, id: randomUUID(), createdAt: instantNow().toString() }
      data.autoTags.push(tag)
      return { value: tag, dirty: true }
    })
  }

  async pendingAutoTagsFor(docPath: string, file: string): Promise<PendingAutoTag[]> {
    const data = await this.read()
    return data.autoTags.filter((t) => t.docPath === docPath && t.file === file)
  }

  /** Returns an already-confirmed example for this exact image and face box, if one exists. */
  async confirmedExampleFor(
    fileDigest: string,
    boxKey: string,
    modelId: FaceRecognitionModelId,
  ): Promise<{ example: FaceExample; confirmedPhotos: number } | null> {
    const data = await this.read()
    return this.confirmedExampleFromSnapshot(data, fileDigest, boxKey, modelId)
  }

  /** Record a confirmed example after a person is chosen/confirmed for a face region. */
  async confirmRegion(input: {
    region: CachedFaceRegion
    personName: string
    personPath?: string
  }): Promise<FaceExample> {
    return await this.mutate((data) => {
      const { region, personName, personPath } = input
      const pKey = personIdentityKey(personName, personPath)

      // Scope replacement to the active model pack so confirming under one pack preserves another pack's vectors.
      data.examples = data.examples.filter(
        (ex) =>
          !(
            ex.modelId === region.modelId &&
            ex.fileDigest === region.fileDigest &&
            faceBoxKey(ex.box) === region.boxKey
          ),
      )
      data.autoTags = data.autoTags.filter(
        (t) => !(t.modelId === region.modelId && t.fileDigest === region.fileDigest && t.boxKey === region.boxKey),
      )
      data.ignored = data.ignored.filter((i) => !(i.fileDigest === region.fileDigest && i.boxKey === region.boxKey))
      data.rejections = data.rejections.filter(
        (r) => !(r.fileDigest === region.fileDigest && r.boxKey === region.boxKey && r.personKey === pKey),
      )

      const example: FaceExample = {
        id: randomUUID(),
        modelId: region.modelId,
        personName: personName.trim(),
        ...(personPath ? { personPath } : {}),
        embedding: [...region.embedding],
        sourceDoc: region.docPath,
        sourceFile: region.file,
        fileDigest: region.fileDigest,
        box: region.box,
        createdAt: instantNow().toString(),
      }
      data.examples.push(example)
      return { value: example, dirty: true }
    })
  }

  /** Reject or dismiss a match for a region, removing any old example/auto-tag and suppressing repeat guesses. */
  async rejectRegion(input: { region: CachedFaceRegion; personName?: string; personPath?: string }): Promise<void> {
    await this.mutate((data) => {
      const { region, personName, personPath } = input
      data.examples = data.examples.filter(
        (ex) =>
          !(
            ex.modelId === region.modelId &&
            ex.fileDigest === region.fileDigest &&
            faceBoxKey(ex.box) === region.boxKey
          ),
      )
      data.autoTags = data.autoTags.filter(
        (t) => !(t.modelId === region.modelId && t.fileDigest === region.fileDigest && t.boxKey === region.boxKey),
      )
      if (personName || personPath) {
        const key = personIdentityKey(personName ?? '', personPath)
        const exists = data.rejections.some(
          (r) => r.fileDigest === region.fileDigest && r.boxKey === region.boxKey && r.personKey === key,
        )
        if (!exists) {
          data.rejections.push({
            fileDigest: region.fileDigest,
            boxKey: region.boxKey,
            personKey: key,
            createdAt: instantNow().toString(),
          })
        }
      }
      return { value: undefined, dirty: true }
    })
  }

  /** Forget one person's local examples and auto-tag history without touching document YAML or originals. */
  async forgetPerson(personName: string, personPath?: string): Promise<number> {
    return await this.mutate((data) => {
      const key = personIdentityKey(personName, personPath)
      const lowerName = personName.trim().toLowerCase()
      const before = data.examples.length
      data.examples = data.examples.filter(
        (ex) => !samePersonForRemoval(ex.personName, ex.personPath, personName, personPath),
      )
      data.autoTags = data.autoTags.filter(
        (t) => !samePersonForRemoval(t.personName, t.personPath, personName, personPath),
      )
      data.rejections = data.rejections.filter(
        (r) => r.personKey !== key && (Boolean(personPath) || r.personKey !== lowerName),
      )
      return { value: before - data.examples.length, dirty: true }
    })
  }

  /** Return the set of ignored `boxKey`s for a specific photo digest. */
  async ignoredBoxKeysFor(fileDigest: string): Promise<Set<string>> {
    const data = await this.read()
    return new Set(data.ignored.filter((i) => i.fileDigest === fileDigest).map((i) => i.boxKey))
  }

  /** Mark a background/stranger face region as ignored on this photo (host-local only). */
  async ignoreRegion(region: CachedFaceRegion): Promise<void> {
    await this.mutate((data) => {
      data.examples = data.examples.filter(
        (ex) =>
          !(
            ex.modelId === region.modelId &&
            ex.fileDigest === region.fileDigest &&
            faceBoxKey(ex.box) === region.boxKey
          ),
      )
      data.autoTags = data.autoTags.filter(
        (t) => !(t.modelId === region.modelId && t.fileDigest === region.fileDigest && t.boxKey === region.boxKey),
      )
      const exists = data.ignored.some((i) => i.fileDigest === region.fileDigest && i.boxKey === region.boxKey)
      if (!exists) {
        data.ignored.push({
          fileDigest: region.fileDigest,
          boxKey: region.boxKey,
          createdAt: instantNow().toString(),
        })
      }
      return { value: undefined, dirty: true }
    })
  }

  /** Restore a previously ignored face region on this photo. */
  async unignoreRegion(region: CachedFaceRegion): Promise<void> {
    await this.mutate((data) => {
      const before = data.ignored.length
      data.ignored = data.ignored.filter((i) => !(i.fileDigest === region.fileDigest && i.boxKey === region.boxKey))
      return { value: undefined, dirty: data.ignored.length !== before }
    })
  }

  /** Clear all local recognition vectors, pending auto-tags, rejections, and ignored regions for this notebook. */
  async clearAll(): Promise<void> {
    this.regions.clear()
    await this.mutate((data) => {
      data.examples = []
      data.autoTags = []
      data.rejections = []
      data.ignored = []
      return { value: undefined, dirty: true }
    })
  }

  /** Update cached regions and persisted records after an attachment is renamed on disk. */
  async renameAttachment(docPath: string, oldFile: string, newFile: string): Promise<void> {
    if (!oldFile || !newFile || oldFile === newFile) return
    for (const region of this.regions.values()) {
      if (region.file === oldFile && (!docPath || region.docPath === docPath)) {
        region.file = newFile
      }
    }
    await this.mutate((data) => {
      let changed = false
      for (const ex of data.examples) {
        if (ex.sourceFile === oldFile && (!docPath || ex.sourceDoc === docPath)) {
          ex.sourceFile = newFile
          changed = true
        }
      }
      for (const tag of data.autoTags) {
        if (tag.file === oldFile && (!docPath || tag.docPath === docPath)) {
          tag.file = newFile
          changed = true
        }
      }
      return { value: undefined, dirty: changed }
    })
  }

  /**
   * A photo's picture was replaced in place (a crop or a rotate): its digest is new and every face
   * sits somewhere else. Confirmed faces follow the photo. Each example moves to the new digest
   * with its box where `mapBox` puts it, so the same face is never counted as a second photo of
   * that person. A face that was cropped out keeps its example under the earlier digest.
   *
   * Pending auto-tags are dropped and the next face check writes fresh ones. Ignored and rejected
   * regions record only a coarse box key, which cannot be moved, so they stay with the earlier
   * picture and return with it on undo.
   */
  async replaceAttachmentImage(input: {
    docPath: string
    file: string
    previousDigest: string
    digest: string
    mapBox: (box: NormalizedFaceBox) => NormalizedFaceBox | null
  }): Promise<FaceImageSwap> {
    const { docPath, file, previousDigest, digest, mapBox } = input
    this.forgetRegions(docPath, file)
    return await this.mutate((data) => {
      const swap: FaceImageSwap = { docPath, file, examples: [], autoTags: [] }
      for (const ex of data.examples) {
        if (ex.sourceDoc !== docPath || ex.sourceFile !== file || ex.fileDigest !== previousDigest) continue
        const box = mapBox(ex.box)
        if (!box) continue
        swap.examples.push({ id: ex.id, fileDigest: ex.fileDigest, box: ex.box })
        ex.fileDigest = digest
        ex.box = box
      }
      swap.autoTags = data.autoTags.filter((t) => t.docPath === docPath && t.file === file)
      if (swap.autoTags.length > 0) {
        data.autoTags = data.autoTags.filter((t) => !(t.docPath === docPath && t.file === file))
      }
      return { value: swap, dirty: swap.examples.length > 0 || swap.autoTags.length > 0 }
    })
  }

  /** The earlier picture is back in place: put back what `replaceAttachmentImage` changed. */
  async restoreAttachmentImage(swap: FaceImageSwap): Promise<void> {
    this.forgetRegions(swap.docPath, swap.file)
    await this.mutate((data) => {
      const earlier = new Map(swap.examples.map((example) => [example.id, example]))
      let changed = false
      for (const ex of data.examples) {
        const was = earlier.get(ex.id)
        if (!was) continue
        ex.fileDigest = was.fileDigest
        ex.box = was.box
        changed = true
      }
      // Auto-tags written since describe boxes of the edited picture, which is gone again.
      const kept = data.autoTags.filter((t) => !(t.docPath === swap.docPath && t.file === swap.file))
      if (kept.length !== data.autoTags.length || swap.autoTags.length > 0) {
        data.autoTags = [...kept, ...swap.autoTags]
        changed = true
      }
      return { value: undefined, dirty: changed }
    })
  }

  /** Face checks of this photo so far describe a picture that changed: a late answer to one must not be learned. */
  private forgetRegions(docPath: string, file: string): void {
    for (const [id, region] of this.regions) {
      if (region.docPath === docPath && region.file === file) this.regions.delete(id)
    }
  }
}

/** What an in-place edit changed in the store, kept so that undoing the edit puts it back exactly. */
export interface FaceImageSwap {
  docPath: string
  file: string
  /** Each moved example as it was before the edit */
  examples: Array<{ id: string; fileDigest: string; box: NormalizedFaceBox }>
  /** The pending auto-tags the edit dropped */
  autoTags: PendingAutoTag[]
}
