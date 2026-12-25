import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import * as path from 'node:path'
import { Hono } from 'hono'
import { dayFile } from '#shared/nbfs/mod.ts'
import { assert, test } from '#test'
import { PlainDate, ZonedDateTime } from '#universal/dates/nbdt/mod.ts'
import { createMomentRoutes, type MomentRoutesOptions } from './moments.ts'

async function makeApp(extra: Partial<MomentRoutesOptions> = {}) {
  const root = await mkdtemp(path.join(tmpdir(), 'sky-moment-routes-'))
  const timeDir = path.join(root, 'time')
  const day = new PlainDate('2026-06-14')
  const dayPath = path.join(timeDir, dayFile(day))
  await mkdir(path.dirname(dayPath), { recursive: true })
  await writeFile(
    dayPath,
    '---\nstarted: 08:00\ntz: UTC\n---\n\n# **2026-06-14 - Sun**\n\n## Professional Complete\n-\n\n## Personal Complete\n-\n',
  )
  const app = new Hono()
  app.route(
    '/day',
    createMomentRoutes({
      timeDir,
      markdownBaseDir: root,
      clock: () => new ZonedDateTime('2026-06-14 08:30', 'UTC'),
      ...extra,
    }),
  )
  return { root, timeDir, dayPath, app }
}

const JSON_HEADERS = { 'content-type': 'application/json', origin: 'http://localhost' }

test('POST /day/:ymd/moments defaults to Personal Complete and supports allowEmpty for photo-first drops', async () => {
  const { root, app, dayPath } = await makeApp()
  try {
    const res = await app.request('http://localhost/day/2026-06-14/moments', {
      method: 'POST',
      headers: JSON_HEADERS,
      body: JSON.stringify({ allowEmpty: true, title: 'Morning walk' }),
    })
    const created = (await res.json()) as { path: string; slug: string; category: string; content: string }
    const lookup = (await (await app.request(`http://localhost/day/2026-06-14/moments/${created.slug}`)).json()) as {
      path: string
      category: string
    }
    const switched = await app.request(`http://localhost/day/2026-06-14/moments/${created.slug}/category`, {
      method: 'PUT',
      headers: JSON_HEADERS,
      body: JSON.stringify({ category: 'Professional' }),
    })
    const dayContent = await readFile(dayPath, 'utf8')

    assert({
      given: 'a moment created with allowEmpty and later switched to Professional',
      should: 'file under actions/moments/, start in Personal Complete, look up cleanly, and move categories on PUT',
      actual: {
        status: res.status,
        slug: created.slug,
        initialCategory: created.category,
        hasType: created.content.includes('type: Moment'),
        lookupCategory: lookup.category,
        switchStatus: switched.status,
        inProfessionalComplete: dayContent.includes(
          '## Professional Complete\n- 08:30 > Moment -> [Morning walk](actions/moments/Morning-walk.md)',
        ),
      },
      expected: {
        status: 201,
        slug: 'Morning-walk',
        initialCategory: 'Personal',
        hasType: true,
        lookupCategory: 'Personal',
        switchStatus: 200,
        inProfessionalComplete: true,
      },
    })
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('POST /day/:ymd/moments/:slug/enrich-tags reads the saved moment and returns enriched tags', async () => {
  let seenSummary = ''
  let seenCaption = ''
  const { root, app } = await makeApp({
    enrichTags: async (input) => {
      seenSummary = input.summary
      seenCaption = input.items?.[0]?.caption ?? ''
      return 'Family/Outdoors; Personal/Walk'
    },
  })
  try {
    const created = (await (
      await app.request('http://localhost/day/2026-06-14/moments', {
        method: 'POST',
        headers: JSON_HEADERS,
        body: JSON.stringify({
          title: 'Morning Walk',
          content: [
            '---',
            'summary: Morning Walk',
            'when: 2026-06-14 08:30',
            'type: Moment',
            'who: Jane Doe',
            'attachments:',
            '  - file: moments/Morning-Walk/2026-06-14_08-30_Trail.jpg',
            '    caption: Walking the trail together at sunrise.',
            '---',
            '',
            '# Morning Walk',
            '',
          ].join('\n'),
        }),
      })
    ).json()) as { slug: string }

    const res = await app.request(`http://localhost/day/2026-06-14/moments/${created.slug}/enrich-tags`, {
      method: 'POST',
      headers: JSON_HEADERS,
      body: '{}',
    })
    const body = (await res.json()) as { tags: string[] }

    assert({
      given: 'a saved Moment with title, who:, and captioned photo enriched via POST /enrich-tags',
      should: 'pass the parsed moment context to the enricher and return the normalized tag list',
      actual: { status: res.status, seenSummary, seenCaption, tags: body.tags },
      expected: {
        status: 200,
        seenSummary: 'Morning Walk',
        seenCaption: 'Walking the trail together at sunrise.',
        tags: ['Family/Outdoors', 'Personal/Walk'],
      },
    })
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
