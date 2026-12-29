import { assert, test } from '#test'
import { isThemesPath, themeHref, THEMES_PAGE, themeSlugOf } from './routes.ts'

test('Slide Themes routes parse /made/themes and /made/themes/<slug> safely', () => {
  assert({
    given: 'themes paths, malformed encodings, and unrelated paths',
    should: 'match /made/themes paths and extract valid slugs cleanly',
    actual: {
      matches: [THEMES_PAGE, '/made/themes/', '/made/themes/atlas-midnight', '/made/reference-files', '/made'].map(
        isThemesPath,
      ),
      slugs: [
        '/made/themes',
        '/made/themes/',
        '/made/themes/atlas-midnight',
        '/made/themes/atlas-midnight/',
        '/made/themes/_api',
        '/made/themes/%E0%A4%A',
      ].map(themeSlugOf),
      hrefs: [themeHref(), themeHref('atlas-midnight')],
    },
    expected: {
      matches: [true, true, true, false, false],
      slugs: [null, null, 'atlas-midnight', 'atlas-midnight', null, null],
      hrefs: ['/made/themes', '/made/themes/atlas-midnight'],
    },
  })
})
