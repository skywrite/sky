import { assert, test } from '#test'
import { WRITING_STYLE_BASE, writingStyleHref, writingStyleRoute } from './routes.ts'

test('writingStyleRoute resolves tabs, trailing slashes, and retired /settings/writing-voice links', () => {
  assert({
    given: 'canonical, trailing-slash, retired, and unknown Writing Style paths',
    should: 'resolve the intended tab and normalize retired or unknown sub-paths safely',
    actual: [
      writingStyleRoute('/settings/me/writing-style'),
      writingStyleRoute('/settings/me/writing-style/learning/'),
      writingStyleRoute('/settings/me/writing-style/try'),
      writingStyleRoute('/settings/me/writing-style/history'),
      writingStyleRoute('/settings/me/writing-style/history/'),
      writingStyleRoute('/settings/writing-voice'),
      writingStyleRoute('/settings/me/writing-style/%E0%A4%A'),
      writingStyleHref('guide'),
      writingStyleHref('learning'),
      writingStyleHref('try'),
      writingStyleHref('history'),
    ],
    expected: [
      { view: 'guide', title: 'Writing Style' },
      { view: 'learning', title: 'Writing Style · Learning' },
      { view: 'try', title: 'Writing Style · Try It' },
      { view: 'history', title: 'Writing Style · History' },
      { view: 'history', title: 'Writing Style · History' },
      { view: 'guide', title: 'Writing Style', canonical: WRITING_STYLE_BASE },
      { view: 'guide', title: 'Writing Style', canonical: WRITING_STYLE_BASE },
      '/settings/me/writing-style',
      '/settings/me/writing-style/learning',
      '/settings/me/writing-style/try',
      '/settings/me/writing-style/history',
    ],
  })
})
