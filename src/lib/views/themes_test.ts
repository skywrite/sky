import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import * as path from 'node:path'
import { assert, test } from '#test'
import { compileView } from './compile.ts'
import {
  createThemesStore,
  CssColor,
  CssGradient,
  FontStack,
  sanitizeSvgBytes,
  slugifyThemeName,
  themesPromptSummary,
} from './themes.ts'
import { createThemeTools } from './themeTool.ts'

test('CSS color, gradient, font, and SVG sanitizers reject injection vectors', () => {
  const dirtySvg = new TextEncoder().encode(
    '<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"><script>evil()</script><circle cx="10" cy="10" r="8"/></svg>',
  )
  const cleanSvg = new TextDecoder().decode(sanitizeSvgBytes(dirtySvg))

  assert({
    given: 'valid and malicious CSS tokens plus a script-bearing SVG',
    should: 'accept safe colors/gradients/fonts, reject injection attempts, and strip scripts and handlers from SVGs',
    actual: {
      validHex: CssColor.safeParse('#1b1730').success,
      validRgba: CssColor.safeParse('rgba(124, 92, 255, 0.18)').success,
      badColor: CssColor.safeParse('#fff; background: url(https://evil.example)').success,
      validGrad: CssGradient.safeParse('radial-gradient(circle at 80% 10%, #2d2063 0%, #0f1021 70%)').success,
      badGrad: CssGradient.safeParse('linear-gradient(red, url(https://evil.example))').success,
      validFont: FontStack.safeParse("'Space Grotesk', -apple-system, sans-serif").success,
      badFont: FontStack.safeParse('Inter; } body { display: none }').success,
      svgClean: !cleanSvg.includes('<script') && !cleanSvg.includes('onload=') && cleanSvg.includes('<circle'),
      slugs: [slugifyThemeName('Midnight Aurora!'), slugifyThemeName('Keynote'), slugifyThemeName('Atlas Board 2027')],
    },
    expected: {
      validHex: true,
      validRgba: true,
      badColor: false,
      validGrad: true,
      badGrad: false,
      validFont: true,
      badFont: false,
      svgClean: true,
      slugs: ['midnight-aurora', 'custom-theme', 'atlas-board-2027'],
    },
  })
})

test(
  { name: 'createThemesStore saves themes with logos, custom fonts, default selection, and Trash removal' },
  async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'sky-themes-store-'))
    const stateDir = path.join(root, 'state/themes')
    const filesDir = path.join(root, 'files/themes')
    const fixturesDir = path.join(root, 'fixtures')
    const trashed: string[] = []
    let tick = 0
    const store = createThemesStore(stateDir, filesDir, () => `2026-12-28 18:0${tick++} UTC`)

    try {
      await mkdir(fixturesDir, { recursive: true })
      const logoFile = path.join(fixturesDir, 'atlas-mark.svg')
      await writeFile(
        logoFile,
        '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><circle cx="12" cy="12" r="10" fill="#7c5cff"/></svg>',
        'utf8',
      )
      const fontFile = path.join(fixturesDir, 'AtlasDisplay.woff2')
      await writeFile(fontFile, new Uint8Array([0x77, 0x4f, 0x46, 0x32, 0x00, 0x01]))

      const saved = await store.save({
        name: 'Atlas Midnight',
        description: 'Board and investor decks with indigo luminance.',
        scheme: 'dark',
        bg: '#0e1020',
        bgGradient: 'radial-gradient(circle at 80% 15%, #231b4d 0%, #0e1020 72%)',
        surface: 'rgba(255, 255, 255, 0.06)',
        border: 'rgba(255, 255, 255, 0.14)',
        fg: '#f6f7ff',
        muted: '#a2a7c8',
        accent: '#7c5cff',
        accentSecondary: '#38d9c0',
        ambientGlow: true,
        headingFont: "'Atlas Display', -apple-system, sans-serif",
        bodyFont: '-apple-system, BlinkMacSystemFont, sans-serif',
        chartColors: ['#7c5cff', '#38d9c0', '#60a5fa', '#f59e0b', '#f472b6'],
        positive: '#34d399',
        negative: '#f87171',
        footerText: 'Atlas Labs · Confidential',
      })

      await store.setLogoFromPath(saved.slug, logoFile, { position: 'bottom-right', height: 26, opacity: 0.9 })
      await store.addFontFromPath(saved.slug, fontFile, { family: 'Atlas Display', weight: '700', style: 'normal' })
      await store.setDefault(saved.slug)

      // Updating description preserves previously uploaded logo and font files
      await store.save({
        slug: saved.slug,
        name: 'Atlas Midnight',
        description: 'Updated executive deck theme.',
        scheme: 'dark',
        bg: '#0e1020',
        surface: 'rgba(255, 255, 255, 0.06)',
        border: 'rgba(255, 255, 255, 0.14)',
        fg: '#f6f7ff',
        muted: '#a2a7c8',
        accent: '#7c5cff',
        headingFont: "'Atlas Display', -apple-system, sans-serif",
        chartColors: ['#7c5cff', '#38d9c0', '#60a5fa'],
        positive: '#34d399',
        negative: '#f87171',
      })

      const resolved = await store.getResolved(saved.slug)
      const defaultBefore = await store.getDefault()
      const summary = themesPromptSummary(await store.list(), defaultBefore)

      const removed = await store.remove(saved.slug, async (target) => {
        trashed.push(path.basename(target))
        await rm(target, { recursive: true, force: true })
      })
      const defaultAfter = await store.getDefault()

      assert({
        given: 'a custom slide theme saved with a logo, custom woff2 font, default pin, update, and Trash removal',
        should: 'inline logo and font data URIs, preserve assets on update, list in prompt summary, and trash cleanly',
        actual: {
          slug: saved.slug,
          hasLogoUri: Boolean(resolved?.logoDataUri?.startsWith('data:image/svg+xml;base64,')),
          logoPosition: resolved?.logo?.position,
          fontCount: resolved?.fontFaces?.length,
          fontFormat: resolved?.fontFaces?.[0]?.format,
          fontHasDataUri: Boolean(resolved?.fontFaces?.[0]?.dataUri.startsWith('data:font/woff2;base64,')),
          defaultBefore,
          summaryHasTheme: summary.includes('`atlas-midnight`') && summary.includes('[default]'),
          removed,
          trashedCount: trashed.length,
          defaultAfter,
        },
        expected: {
          slug: 'atlas-midnight',
          hasLogoUri: true,
          logoPosition: 'bottom-right',
          fontCount: 1,
          fontFormat: 'woff2',
          fontHasDataUri: true,
          defaultBefore: 'atlas-midnight',
          summaryHasTheme: true,
          removed: true,
          trashedCount: 2,
          defaultAfter: null,
        },
      })
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  },
)

test(
  {
    name: 'save_theme and list_themes tools persist themes, attach local logo/font, and produce compilable preview TSX',
  },
  async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'sky-theme-tools-'))
    const store = createThemesStore(path.join(root, 'state/themes'), path.join(root, 'files/themes'))
    const notebookDir = path.join(root, 'notebook')
    await mkdir(path.join(notebookDir, 'assets'), { recursive: true })
    await writeFile(
      path.join(notebookDir, 'assets/brand.svg'),
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><rect width="24" height="24" fill="#6366f1"/></svg>',
    )
    await writeFile(path.join(notebookDir, 'assets/BrandSans.woff2'), new Uint8Array([0x77, 0x4f, 0x46, 0x32, 0x01]))

    const { save_theme, list_themes } = createThemeTools(store, { notebookDir })
    const ctx = {
      toolCallId: 'call-theme-1',
      messages: [],
      abortSignal: new AbortController().signal,
    } as unknown as Parameters<NonNullable<typeof save_theme.execute>>[1]

    try {
      const res = (await save_theme.execute!(
        {
          name: 'Nova Violet',
          description: 'Product launch and executive decks.',
          scheme: 'dark',
          bg: '#0c0d18',
          bgGradient: 'radial-gradient(circle at 80% 10%, #261c54 0%, #0c0d18 70%)',
          surface: 'rgba(255, 255, 255, 0.06)',
          border: 'rgba(255, 255, 255, 0.14)',
          fg: '#f4f6ff',
          muted: '#9da4c4',
          accent: '#7c5cff',
          accentSecondary: '#38bdf8',
          ambientGlow: true,
          headingFont: "'Brand Sans', -apple-system, sans-serif",
          chartColors: ['#7c5cff', '#38bdf8', '#34d399', '#fbbf24', '#fb7185'],
          positive: '#34d399',
          negative: '#fb7185',
          logoPath: 'assets/brand.svg',
          logoPosition: 'top-left',
          fontPaths: [{ family: 'Brand Sans', path: 'assets/BrandSans.woff2', weight: '700' }],
          setAsDefault: true,
        },
        ctx,
      )) as Record<string, unknown>

      const preview = res.view as { title: string; code: string; data: string }
      const compiled = await compileView(preview.code)
      const listed = (await list_themes.execute!({}, ctx)) as {
        defaultTheme: string
        custom: Array<{ slug: string; hasLogo: boolean; fonts: string[] }>
      }

      assert({
        given: 'save_theme invoked with a local logo, woff2 font, and setAsDefault',
        should: 'save theme with assets, return compilable 3-slide preview TSX, and report it via list_themes',
        actual: {
          ok: res.ok,
          slug: res.slug,
          themeHref: res.themeHref,
          hasLogo: res.hasLogo,
          fontCount: res.fontCount,
          previewCompiled: compiled.ok,
          defaultTheme: listed.defaultTheme,
          customCount: listed.custom.length,
          listedFonts: listed.custom[0]?.fonts,
        },
        expected: {
          ok: true,
          slug: 'nova-violet',
          themeHref: '/made/themes/nova-violet',
          hasLogo: true,
          fontCount: 1,
          previewCompiled: true,
          defaultTheme: 'nova-violet',
          customCount: 1,
          listedFonts: ['Brand Sans (700 normal)'],
        },
      })
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  },
)
