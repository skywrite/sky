import { assert, test } from '#test'
import { viewsOfRuns } from './chatViews.ts'

test('viewsOfRuns extracts render_view, save_app, and save_theme preview cards with their canonical links', () => {
  const runs = [
    {
      tool: 'save_app',
      status: 'success',
      callId: 'c1',
      output: {
        ok: true,
        kind: 'app',
        slug: 'weekly-focus',
        url: '/apps/weekly-focus',
        view: {
          title: 'Weekly Focus',
          code: 'export default function View() { return null }',
          data: '{"score":88}',
          mediaSlug: 'weekly-focus',
        },
      },
    },
    {
      tool: 'save_theme',
      status: 'success',
      callId: 'c2',
      output: {
        ok: true,
        themeHref: '/made/themes/aurora',
        view: {
          title: 'Aurora · Theme Preview',
          code: 'export default function View() { return null }',
        },
      },
    },
    {
      tool: 'render_view',
      status: 'error',
      callId: 'c3',
      output: { ok: false, error: 'Failed' },
    },
  ]

  const extracted = viewsOfRuns(runs)
  assert({
    given: 'a chat turn containing save_app, save_theme, and a failed render_view',
    should: 'return live preview cards for save_app and save_theme with their respective App and Theme links',
    actual: extracted.map((e) => ({
      key: e.key,
      title: e.view.title,
      mediaSlug: e.view.mediaSlug,
      savedApp: e.savedApp,
      themeHref: e.themeHref,
    })),
    expected: [
      {
        key: 'c1',
        title: 'Weekly Focus',
        mediaSlug: 'weekly-focus',
        savedApp: { slug: 'weekly-focus', href: '/apps/weekly-focus' },
        themeHref: undefined,
      },
      {
        key: 'c2',
        title: 'Aurora · Theme Preview',
        mediaSlug: undefined,
        savedApp: undefined,
        themeHref: '/made/themes/aurora',
      },
    ],
  })
})
