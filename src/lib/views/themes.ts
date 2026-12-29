import { mkdir, readdir, readFile, stat, writeFile } from 'node:fs/promises'
import * as path from 'node:path'
import { z } from 'zod'
import { atomicWrite, readOptional } from '#lib/outbox/files.ts'
import { ZonedDateTime } from '#universal/dates/nbdt/mod.ts'
import {
  AssetFilename,
  BUILTIN_THEME_SLUGS,
  BUILTIN_THEMES,
  type BuiltinThemeMeta,
  type BuiltinThemeSlug,
  CssColor,
  CssGradient,
  CustomThemeSlug,
  FontStack,
  LogoPosition,
  RESERVED_CUSTOM_SLUGS,
  type ResolvedFontFace,
  type ResolvedSlideTheme,
  SlideThemeInput,
  SlideThemeRecord,
  ThemeFontAsset,
  ThemeLogoAsset,
  ThemeSlug,
} from './themeTypes.ts'

export {
  AssetFilename,
  BUILTIN_THEME_SLUGS,
  BUILTIN_THEMES,
  type BuiltinThemeMeta,
  type BuiltinThemeSlug,
  CssColor,
  CssGradient,
  CustomThemeSlug,
  FontStack,
  LogoPosition,
  type ResolvedFontFace,
  type ResolvedSlideTheme,
  SlideThemeInput,
  SlideThemeRecord,
  ThemeFontAsset,
  ThemeLogoAsset,
  ThemeSlug,
}

const ThemePrefsSchema = z.strictObject({
  defaultTheme: ThemeSlug.nullable().optional(),
})

const MAX_LOGO_BYTES = 2 * 1024 * 1024
const MAX_FONT_BYTES = 3 * 1024 * 1024

const LOGO_MIMES: Record<string, ThemeLogoAsset['mime']> = {
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
}

const FONT_MIMES: Record<string, { mime: ThemeFontAsset['mime']; format: ResolvedFontFace['format'] }> = {
  '.woff2': { mime: 'font/woff2', format: 'woff2' },
  '.woff': { mime: 'font/woff', format: 'woff' },
  '.ttf': { mime: 'font/ttf', format: 'truetype' },
  '.otf': { mime: 'font/otf', format: 'opentype' },
}

export function slugifyThemeName(name: string): string {
  const base = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 56)
  if (!base || RESERVED_CUSTOM_SLUGS.has(base)) return 'custom-theme'
  return base
}

export function sanitizeSvgBytes(bytes: Uint8Array): Uint8Array {
  const text = new TextDecoder().decode(bytes)
  const cleaned = text
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/<foreignObject[\s\S]*?<\/foreignObject>/gi, '')
    .replace(/\son[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '')
  return new TextEncoder().encode(cleaned)
}

export function logoMimeForName(filename: string): ThemeLogoAsset['mime'] | null {
  return LOGO_MIMES[path.extname(filename).toLowerCase()] ?? null
}

export function fontInfoForName(
  filename: string,
): { mime: ThemeFontAsset['mime']; format: ResolvedFontFace['format'] } | null {
  return FONT_MIMES[path.extname(filename).toLowerCase()] ?? null
}

function safeAssetName(original: string, prefix: string): string {
  const ext = path.extname(original).toLowerCase()
  const stem = path
    .basename(original, path.extname(original))
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48)
  return AssetFilename.parse(`${stem || prefix}${ext}`)
}

function fontFormatOfMime(mime: ThemeFontAsset['mime']): ResolvedFontFace['format'] {
  if (mime === 'font/woff2') return 'woff2'
  if (mime === 'font/woff') return 'woff'
  if (mime === 'font/ttf') return 'truetype'
  return 'opentype'
}

export function themesPromptSummary(themes: readonly SlideThemeRecord[], defaultTheme: string | null): string {
  if (themes.length === 0 && !defaultTheme) return ''
  const lines = [
    'Saved Sky Slides themes (pass `defaultTheme="<slug>"` to `<SlideDeck>` when the owner requests a theme, or omit to use the default):',
  ]
  if (defaultTheme) lines.push(`- Default deck theme: \`${defaultTheme}\``)
  for (const theme of themes) {
    const def = theme.slug === defaultTheme ? ' [default]' : ''
    const desc = theme.description ? ` — ${theme.description}` : ''
    const extras: string[] = []
    if (theme.logo) extras.push('logo')
    if (theme.fonts?.length) extras.push(`fonts: ${theme.fonts.map((f) => f.family).join(', ')}`)
    const suffix = extras.length ? ` (${extras.join('; ')})` : ''
    lines.push(`- \`${theme.slug}\`: "${theme.name}" (${theme.scheme})${def}${desc}${suffix}`)
  }
  return lines.join('\n')
}

export function createThemesStore(
  stateDir: string,
  filesDir: string,
  now: () => string = () => ZonedDateTime.now().toString(),
) {
  const prefsFile = path.join(stateDir, '_prefs.json')
  const recordFile = (slug: string) => path.join(stateDir, `${CustomThemeSlug.parse(slug)}.json`)
  const assetsDir = (slug: string) => path.join(filesDir, CustomThemeSlug.parse(slug))

  async function getDefault(): Promise<string | null> {
    const raw = await readOptional(prefsFile)
    if (!raw) return null
    try {
      const parsed = ThemePrefsSchema.safeParse(JSON.parse(raw))
      const slug = parsed.success ? (parsed.data.defaultTheme ?? null) : null
      if (!slug) return null
      if ((BUILTIN_THEME_SLUGS as readonly string[]).includes(slug)) return slug
      const exists = await get(slug)
      return exists ? slug : null
    } catch {
      return null
    }
  }

  async function setDefault(slug: string | null): Promise<string | null> {
    if (slug !== null) {
      const parsed = ThemeSlug.parse(slug)
      const isBuiltin = (BUILTIN_THEME_SLUGS as readonly string[]).includes(parsed)
      if (!isBuiltin && !(await get(parsed))) {
        throw new Error(`Theme “${parsed}” does not exist.`)
      }
      await mkdir(stateDir, { recursive: true })
      await atomicWrite(prefsFile, JSON.stringify({ defaultTheme: parsed }, null, 2))
      return parsed
    }
    await mkdir(stateDir, { recursive: true })
    await atomicWrite(prefsFile, JSON.stringify({ defaultTheme: null }, null, 2))
    return null
  }

  async function get(slug: string): Promise<SlideThemeRecord | null> {
    const parsedSlug = CustomThemeSlug.safeParse(slug)
    if (!parsedSlug.success) return null
    const raw = await readOptional(recordFile(parsedSlug.data))
    if (!raw) return null
    try {
      return SlideThemeRecord.parse(JSON.parse(raw))
    } catch {
      return null
    }
  }

  async function list(): Promise<SlideThemeRecord[]> {
    let names: string[]
    try {
      names = await readdir(stateDir)
    } catch {
      return []
    }
    const items: SlideThemeRecord[] = []
    for (const name of names) {
      if (!name.endsWith('.json') || name.startsWith('_')) continue
      const slug = name.slice(0, -5)
      const record = await get(slug)
      if (record) items.push(record)
    }
    return items.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
  }

  async function resolve(record: SlideThemeRecord): Promise<ResolvedSlideTheme> {
    let logoDataUri: string | undefined
    if (record.logo) {
      try {
        const bytes = await readFile(path.join(assetsDir(record.slug), record.logo.filename))
        logoDataUri = `data:${record.logo.mime};base64,${Buffer.from(bytes).toString('base64')}`
      } catch {
        // Asset moved or missing; render theme cleanly without the logo.
      }
    }

    const fontFaces: ResolvedFontFace[] = []
    if (record.fonts?.length) {
      for (const font of record.fonts) {
        try {
          const bytes = await readFile(path.join(assetsDir(record.slug), font.filename))
          fontFaces.push({
            family: font.family,
            weight: font.weight,
            style: font.style,
            format: fontFormatOfMime(font.mime),
            dataUri: `data:${font.mime};base64,${Buffer.from(bytes).toString('base64')}`,
          })
        } catch {
          // Skip missing font file; CSS font stack fallback applies.
        }
      }
    }

    return {
      ...record,
      ...(logoDataUri && { logoDataUri }),
      ...(fontFaces.length > 0 && { fontFaces }),
    }
  }

  async function getResolved(slug: string): Promise<ResolvedSlideTheme | null> {
    const record = await get(slug)
    return record ? resolve(record) : null
  }

  async function listResolved(): Promise<ResolvedSlideTheme[]> {
    const items = await list()
    return Promise.all(items.map(resolve))
  }

  async function save(rawInput: SlideThemeInput): Promise<SlideThemeRecord> {
    const input = SlideThemeInput.parse(rawInput)
    const slug = input.slug ?? slugifyThemeName(input.name)
    const existing = await get(slug)
    const stamp = now()
    const record: SlideThemeRecord = SlideThemeRecord.parse({
      ...input,
      slug,
      // Preserve previously attached logo/fonts when updating colors/copy without re-specifying them.
      ...(input.logo === undefined && existing?.logo ? { logo: existing.logo } : {}),
      ...(input.fonts === undefined && existing?.fonts ? { fonts: existing.fonts } : {}),
      createdAt: existing?.createdAt ?? stamp,
      updatedAt: stamp,
    })
    await mkdir(stateDir, { recursive: true })
    await atomicWrite(recordFile(slug), JSON.stringify(record, null, 2))
    return record
  }

  async function setLogo(
    slug: string,
    file: { name: string; bytes: Uint8Array },
    options?: Partial<Pick<ThemeLogoAsset, 'position' | 'height' | 'opacity' | 'onCoverOnly'>>,
  ): Promise<SlideThemeRecord> {
    const existing = await get(slug)
    if (!existing) throw new Error(`Theme “${slug}” does not exist.`)
    const mime = logoMimeForName(file.name)
    if (!mime) throw new Error('Logo must be an SVG, PNG, WebP, or JPEG image.')
    if (file.bytes.byteLength === 0 || file.bytes.byteLength > MAX_LOGO_BYTES) {
      throw new Error('Logo file must be between 1 byte and 2 MB.')
    }
    const cleanBytes = mime === 'image/svg+xml' ? sanitizeSvgBytes(file.bytes) : file.bytes
    const filename = safeAssetName(file.name, 'logo')
    const dir = assetsDir(existing.slug)
    await mkdir(dir, { recursive: true })
    await writeFile(path.join(dir, filename), cleanBytes)
    const logo = ThemeLogoAsset.parse({
      filename,
      mime,
      position: options?.position ?? existing.logo?.position ?? 'top-right',
      height: options?.height ?? existing.logo?.height ?? 24,
      opacity: options?.opacity ?? existing.logo?.opacity ?? 0.92,
      ...(options?.onCoverOnly !== undefined
        ? { onCoverOnly: options.onCoverOnly }
        : existing.logo?.onCoverOnly !== undefined
          ? { onCoverOnly: existing.logo.onCoverOnly }
          : {}),
    })
    const { createdAt: _createdAt, updatedAt: _updatedAt, ...rest } = existing
    return save({ ...rest, logo })
  }

  async function setLogoFromPath(
    slug: string,
    sourcePath: string,
    options?: Partial<Pick<ThemeLogoAsset, 'position' | 'height' | 'opacity' | 'onCoverOnly'>>,
  ): Promise<SlideThemeRecord> {
    const info = await stat(sourcePath).catch(() => null)
    if (!info?.isFile()) throw new Error(`Logo file not found at ${sourcePath}.`)
    if (info.size > MAX_LOGO_BYTES) throw new Error('Logo file exceeds 2 MB limit.')
    const bytes = new Uint8Array(await readFile(sourcePath))
    return setLogo(slug, { name: path.basename(sourcePath), bytes }, options)
  }

  async function removeLogo(
    slug: string,
    moveToTrash: (filePath: string) => Promise<unknown>,
  ): Promise<SlideThemeRecord | null> {
    const existing = await get(slug)
    if (!existing) return null
    if (existing.logo) {
      const target = path.join(assetsDir(existing.slug), existing.logo.filename)
      if ((await stat(target).catch(() => null))?.isFile()) {
        await moveToTrash(target)
      }
    }
    const { logo: _removed, ...rest } = existing
    const stamp = now()
    const updated = SlideThemeRecord.parse({ ...rest, updatedAt: stamp })
    await atomicWrite(recordFile(existing.slug), JSON.stringify(updated, null, 2))
    return updated
  }

  async function addFont(
    slug: string,
    file: { name: string; bytes: Uint8Array },
    meta: { family: string; weight?: string; style?: 'normal' | 'italic' },
  ): Promise<SlideThemeRecord> {
    const existing = await get(slug)
    if (!existing) throw new Error(`Theme “${slug}” does not exist.`)
    const fontInfo = fontInfoForName(file.name)
    if (!fontInfo) throw new Error('Font must be a .woff2, .woff, .ttf, or .otf file.')
    if (file.bytes.byteLength === 0 || file.bytes.byteLength > MAX_FONT_BYTES) {
      throw new Error('Font file must be between 1 byte and 3 MB.')
    }
    const filename = safeAssetName(file.name, 'font')
    const dir = assetsDir(existing.slug)
    await mkdir(dir, { recursive: true })
    await writeFile(path.join(dir, filename), file.bytes)
    const entry = ThemeFontAsset.parse({
      family: meta.family,
      filename,
      mime: fontInfo.mime,
      weight: meta.weight ?? '400',
      style: meta.style ?? 'normal',
    })
    const prev = (existing.fonts ?? []).filter((f) => f.filename !== filename)
    if (prev.length >= 4) throw new Error('A theme can include at most 4 custom font files.')
    const { createdAt: _createdAt, updatedAt: _updatedAt, ...rest } = existing
    return save({ ...rest, fonts: [...prev, entry] })
  }

  async function addFontFromPath(
    slug: string,
    sourcePath: string,
    meta: { family: string; weight?: string; style?: 'normal' | 'italic' },
  ): Promise<SlideThemeRecord> {
    const info = await stat(sourcePath).catch(() => null)
    if (!info?.isFile()) throw new Error(`Font file not found at ${sourcePath}.`)
    if (info.size > MAX_FONT_BYTES) throw new Error('Font file exceeds 3 MB limit.')
    const bytes = new Uint8Array(await readFile(sourcePath))
    return addFont(slug, { name: path.basename(sourcePath), bytes }, meta)
  }

  async function removeFont(
    slug: string,
    filename: string,
    moveToTrash: (filePath: string) => Promise<unknown>,
  ): Promise<SlideThemeRecord | null> {
    const existing = await get(slug)
    if (!existing) return null
    const parsedName = AssetFilename.safeParse(filename)
    if (!parsedName.success) return existing
    const target = path.join(assetsDir(existing.slug), parsedName.data)
    if ((await stat(target).catch(() => null))?.isFile()) {
      await moveToTrash(target)
    }
    const remaining = (existing.fonts ?? []).filter((f) => f.filename !== parsedName.data)
    const { fonts: _old, ...rest } = existing
    const updated = SlideThemeRecord.parse({
      ...rest,
      ...(remaining.length > 0 ? { fonts: remaining } : {}),
      updatedAt: now(),
    })
    await atomicWrite(recordFile(existing.slug), JSON.stringify(updated, null, 2))
    return updated
  }

  async function remove(slug: string, moveToTrash: (filePath: string) => Promise<unknown>): Promise<boolean> {
    const parsedSlug = CustomThemeSlug.safeParse(slug)
    if (!parsedSlug.success) return false
    const existing = await get(parsedSlug.data)
    if (!existing) return false
    await moveToTrash(recordFile(parsedSlug.data))
    const dir = assetsDir(parsedSlug.data)
    if ((await stat(dir).catch(() => null))?.isDirectory()) {
      await moveToTrash(dir)
    }
    const currentDefault = await getDefault()
    if (currentDefault === parsedSlug.data) {
      await setDefault(null)
    }
    return true
  }

  return {
    stateDir,
    filesDir,
    get,
    getResolved,
    list,
    listResolved,
    getDefault,
    setDefault,
    save,
    setLogo,
    setLogoFromPath,
    removeLogo,
    addFont,
    addFontFromPath,
    removeFont,
    remove,
  }
}

export type ThemesStore = ReturnType<typeof createThemesStore>
