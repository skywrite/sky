import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import * as path from 'node:path'
import { serve } from '@hono/node-server'
import type { AssignmentCommand, AssignmentDetails, AssignmentReport } from '#lib/agents/assignments.ts'
import type { OwnerCommand, Report as BrokerReport } from '#lib/agents/broker/protocol.ts'
import type { AgentsHost } from '#lib/agents/host.ts'
import { pressRelations, type AgentSummary } from '#lib/agents/types.ts'
import { replyDay, replyFixture } from '#lib/needsResponse/replyTestHelpers.ts'
import { dayFile } from '#shared/nbfs/mod.ts'
import { assert, test } from '#test'
import { ZonedDateTime } from '#universal/dates/nbdt/mod.ts'
import { createTestHttpApp } from './httpTestHelpers.ts'
import { launchSharedBrowser, maybeScreenshot, runWysiwygE2e } from './httpWysiwygE2eTestHelpers.ts'

test(
  {
    name: 'Needs You puts what can’t wait first, answers it in one press, and brings the rest up when that is done',
    timeout: 60000,
  },
  async (t) => {
    const f = await replyFixture()
    const today = 'time/' + dayFile(replyDay)
    const summary = path.join(path.dirname('time/' + dayFile(replyDay.addDays(-3))), 'summary.md')
    const promise = 'Send Alex Chen the signed quote'
    try {
      await runWysiwygE2e(
        t,
        {
          initialMarkdown: '---\nstarted: 08:00\ntz: UTC\n---\n\n## Professional Todos\n\n- Review Atlas\n',
          file: today,
          files: {
            'people/Jane-Doe.md': '---\nname: Jane Doe\n---\n',
            'people/Alex-Chen.md': '---\nname: Alex Chen\n---\n',
            [summary]:
              '# Daily Summary\n\n## Commitments Made\n\n| What | To | When |\n| --- | --- | --- |\n| Send the signed quote | Alex Chen | |\n',
          },
          tempPrefix: 'needs-you-',
          day: true,
          store: true,
          people: true,
          now: new ZonedDateTime({ date: replyDay.ymd, time: '10:24', timezone: 'UTC' }),
          // The two requests stay: a look through this notebook would find no conversations.
          needsResponse: { ...f.host, refreshIfStale: () => {} },
          needsYou: {
            read: async (asks) =>
              asks.map(({ id }) =>
                id.endsWith('abc12')
                  ? {
                      kind: 'decision',
                      line: 'Talk about the launch brief with {from} this afternoon?',
                      people: [],
                      due: replyDay.ymd + ' 12:00',
                      answers: [
                        { short: 'Yes', says: 'Yes, this afternoon works.' },
                        { short: 'By email', says: 'Please send both questions by email.' },
                      ],
                    }
                  : { kind: 'response', line: '{from} has two questions', people: [], due: null, answers: [] },
              ),
            find: async () => [
              { commitment: 0, line: 'You promised {to} the signed quote', todo: promise, personal: false, due: null },
            ],
          },
        },
        async ({ page, origin, errors, file }) => {
          page.setDefaultTimeout(8000)
          const button = (name: string | RegExp) => page.getByRole('button', { name, exact: true })
          const row = (text: string) => page.locator('.sky-ny-row').filter({ hasText: text })
          const settled = page.locator('.sky-ny-done')
          const dialog = page.locator('.mantine-Modal-content')
          const glance = page.locator('.sky-ny-glance')
          await page.goto(origin + '/?view=record')
          await page.locator('.sky-side').getByRole('link', { name: 'Needs You 3', exact: true }).click()
          await row('Jane Doe').waitFor()
          assert({
            given: 'a decision due at noon, a question and a promise that can wait',
            should: 'show the decision with its answers and keep the rest under one line',
            actual: [
              await page.title(),
              await glance.innerText(),
              await page.locator('.sky-ny-ghead').first().innerText(),
              await row('Jane Doe').getByRole('button').allInnerTexts(),
              await button('Two more can wait.').getAttribute('aria-expanded'),
              await row('Jane Doe').getByRole('link').getAttribute('href'),
              await row('Jane Doe').locator('.sky-ny-request-time').innerText(),
            ],
            expected: [
              'sky · Needs You',
              'One thing can’t wait.',
              'Before Noon',
              ['Yes', 'By email'],
              'false',
              '/people/jane-doe',
              'Received ' + replyDay.ymd + ' 10:04',
            ],
          })

          f.controls.outputs.push('Yes, this afternoon works. Does 3 suit you?')
          await button('Yes, this afternoon works.').click()
          await page.locator('.sky-writing-draft-body').getByText('Does 3 suit you?').waitFor()
          assert({
            given: 'an answer pressed on the row',
            should: 'have the reply written to say it, and send nothing yet',
            actual: [
              await dialog.getByRole('radio', { name: /^Yes/ }).getAttribute('aria-checked'),
              f.generated.at(-1),
              f.sent.length,
            ],
            expected: ['true', 'Yes, this afternoon works.', 0],
          })
          await button('Review reply to Jane Doe').click()
          await button('Reply in thread').click()
          await settled.getByText('You answered').waitFor()
          // The last urgent thing is done, so the rest comes up by itself.
          await row('Alex Chen has two questions').getByRole('button', { name: 'Reply' }).waitFor()
          await page.locator('.sky-ny-more[data-open]').waitFor()
          assert({
            given: 'the reply sent from there',
            should: 'say so where the row stood, close the dialog, and show what is left',
            actual: [
              f.sent,
              await settled.innerText(),
              await glance.innerText(),
              await dialog.count(),
              new URL(page.url()).pathname,
            ],
            expected: [
              ['Yes, this afternoon works. Does 3 suit you?'],
              'You answered Jane Doe in Gmail.',
              'Two things need you. Both can wait.',
              0,
              '/needs-you',
            ],
          })

          await row('signed quote').getByRole('button', { name: 'Open' }).click()
          await button('Add to Today').click()
          await settled.filter({ hasText: promise }).waitFor()
          const added = (await readFile(file, 'utf8')).includes(promise)
          await settled.filter({ hasText: promise }).getByRole('button', { name: 'Undo' }).click()
          await row('signed quote').waitFor()
          assert({
            given: 'a promise added to today’s to-dos and then undone',
            should: 'write the to-do into the day and take it out again',
            actual: [added, (await readFile(file, 'utf8')).includes(promise)],
            expected: [true, false],
          })

          await row('two questions').getByRole('button', { name: 'Reply' }).click()
          await dialog.getByRole('button', { name: 'Tomorrow' }).click()
          await settled.filter({ hasText: 'Comes back tomorrow.' }).waitFor()
          await dialog.waitFor({ state: 'hidden' })
          await page.setViewportSize({ width: 390, height: 844 })
          await page.goto(origin + '/needs-you')
          await row('signed quote').waitFor()
          const kept = (await f.host.list()).items.map(({ sender }) => sender)
          await button('You set 1 aside').click()
          assert({
            given: 'a message put off until tomorrow, read again on a phone',
            should: 'leave it off this page with a way back, keep it in the day’s list, and fit the screen',
            actual: [
              await page.locator('.sky-ny-row').count(),
              (await page.locator('.sky-ny-log').innerText()).split(/\n+/),
              kept,
              await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
            ],
            expected: [
              1,
              [
                'Received ' + replyDay.ymd + ' 10:04',
                'Alex Chen has two questions.',
                'comes back tomorrow',
                'Bring back',
              ],
              ['Alex Chen'],
              true,
            ],
          })
          await button('Bring back').click()
          await row('two questions').waitFor()
          assert({ given: 'the whole visit', should: 'leave no errors in the page', actual: errors, expected: [] })
        },
      )
    } finally {
      await f.dispose()
    }
  },
)

test(
  {
    name: 'Needs You settles agent approach holds, review product tables, folder changes, and outbound sends',
    timeout: 60000,
  },
  async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'sky-ny-agent-dialogs-'))
    const dayPath = path.join(root, 'time', dayFile(replyDay))
    await mkdir(path.dirname(dayPath), { recursive: true })
    await writeFile(dayPath, '---\nstarted: 08:00\ntz: UTC\n---\n\n## Professional Todos\n\n- Check Atlas\n')

    const rev1 = '1'.repeat(64)
    const rev2 = '2'.repeat(64)
    const rev3 = '3'.repeat(64)
    const folderReqId = randomUUID()
    const sendReqId = randomUUID()
    const folderId = randomUUID()
    const accountId = randomUUID()
    const registration = 'reg-atlas-1'

    const productTable = [
      '| Product | Folder | Photo | Seller | Price | Match | Concerns | Recommendation |',
      '| --- | --- | --- | --- | --- | --- | --- | --- |',
      '| Atlas lamp | `Samples` | `desk/lamp.jpg` | Example Studio | $45 | Confirmed | Cord length | Research further. |',
    ].join('\n')

    const assignments = new Map<string, AssignmentDetails>([
      [
        'samples',
        {
          id: 'samples',
          revision: rev1,
          title: 'Lamp finishes',
          status: 'working',
          summary: 'Checking the rest of the catalog.',
          continuingActions: [folderReqId],
          brief: 'Compare the samples.',
          feedback: '',
          draft: '',
          hasOpenInvitation: true,
          preview: { summary: 'Two finishes are available.', question: 'Should I include the brushed finish?' },
        },
      ],
      [
        'approach-1',
        {
          id: 'approach-1',
          revision: rev1,
          title: 'Launch plan',
          status: 'waiting',
          summary: 'Proposed approach for “Launch plan”. Choose “Approve approach” to start.',
          brief: 'Draft the launch plan.',
          feedback: '',
          draft: '',
          awaitingGoAhead: true,
        },
      ],
      [
        'approach-2',
        {
          id: 'approach-2',
          revision: rev2,
          title: 'Press list',
          status: 'waiting',
          summary: 'Proposed approach for “Press list”. Choose “Approve approach” to start.',
          brief: 'Compile the press list.',
          feedback: '',
          draft: '',
          awaitingGoAhead: true,
        },
      ],
      [
        'product-review-1',
        {
          id: 'product-review-1',
          revision: rev3,
          title: 'Lamp options',
          status: 'review',
          summary: 'The product table meets the agreed criteria.',
          brief: 'Compare desk lamps.',
          feedback: '',
          draft: productTable,
        },
      ],
    ])
    assignments.set('options', {
      id: 'options',
      revision: rev2,
      title: 'Fixture colors',
      status: 'working',
      summary: 'Comparing shades.',
      brief: 'Compare color options.',
      feedback: '',
      draft: '',
      hasOpenInvitation: true,
      requestCategory: 'decision',
      openQuestion: 'Which shade should I shortlist?',
    })
    assignments.set('access', {
      id: 'access',
      revision: rev3,
      title: 'Supplier catalog',
      status: 'failed',
      summary: 'The catalog link expired.',
      brief: 'Check the catalog.',
      feedback: '',
      draft: '',
    })
    const assignmentCommands: AssignmentCommand[] = []
    const guestServer = serve({
      hostname: '127.0.0.1',
      port: 0,
      fetch: async (req) => {
        const url = new URL(req.url)
        if (url.searchParams.get('history') === '1') {
          return Response.json({
            protocol: 1,
            agent: 'atlas',
            items: [],
            requestHistory: [
              {
                work: 'options',
                at: 1700000000000,
                title: 'Do you have the finish chart?',
                outcome: 'withdrawn',
                reason: 'The catalog now includes a finish chart.',
              },
            ],
          })
        }
        if (url.searchParams.get('check') === '1') {
          return Response.json({ protocol: 1, agent: 'atlas', items: [] })
        }
        if (req.method === 'POST') {
          const cmd = (await req.json()) as AssignmentCommand
          assignmentCommands.push(cmd)
          if (cmd.action === 'revise') {
            const current = assignments.get(cmd.id)!
            assignments.set(cmd.id, {
              ...current,
              revision: 'a'.repeat(64),
              summary: 'Revised approach — ' + cmd.feedback,
              awaitingGoAhead: true,
            })
          } else if (cmd.action === 'approveApproach') {
            const current = assignments.get(cmd.id)!
            assignments.set(cmd.id, {
              ...current,
              revision: 'b'.repeat(64),
              status: 'working',
              summary: 'Working on it now.',
              awaitingGoAhead: undefined,
            })
          }
          const report: AssignmentReport = {
            protocol: 1,
            agent: 'atlas',
            items: [...assignments.values()].map(
              ({ brief: _b, feedback: _f, draft: _d, preview: _p, ...summary }) => summary,
            ),
            selected: 'id' in cmd ? assignments.get(cmd.id) : undefined,
          }
          return Response.json(report)
        }
        const selectedId = url.searchParams.get('id')
        const report: AssignmentReport = {
          protocol: 1,
          agent: 'atlas',
          items: [...assignments.values()].map(
            ({ brief: _b, feedback: _f, draft: _d, preview: _p, ...summary }) => summary,
          ),
          ...(selectedId && assignments.has(selectedId) ? { selected: assignments.get(selectedId) } : {}),
        }
        return Response.json(report)
      },
    })

    const guestAddress = guestServer.address()
    if (!guestAddress || typeof guestAddress === 'string') throw new Error('No guest test address')

    let pending: BrokerReport['pending'] = [
      {
        id: folderReqId,
        at: 1_700_000_000_000,
        version: 'v1',
        sender: 'Catalog',
        folderScope: 'Writable subfolder',
        request: {
          op: 'folder.modify',
          folder: folderId,
          path: 'notes.md',
          version: 'f'.repeat(32),
          content: 'Updated synthetic notes.',
        },
      },
      {
        id: sendReqId,
        at: 1_700_000_001_000,
        version: 'v2',
        sender: 'atlas@example.com',
        request: {
          op: 'send',
          account: accountId,
          target: 'jane@example.com',
          subject: 'Lamp quote',
          text: 'Here is the synthetic quote.',
        },
      },
    ]
    const brokerReviews: OwnerCommand[] = []
    const brokerReport = (): BrokerReport => ({
      settings: {
        paused: false,
        requestsPerHour: 60,
        network: 'observe',
        destinations: [],
        monitor: false,
        browserSites: [],
        publish: 'review',
        signup: 'review',
        publishAt: [],
        signupAt: [],
        auditor: false,
      },
      version: 1,
      accounts: [],
      grants: [],
      pending,
      activity: [],
      connected: true,
      network: false,
      findings: [],
    })

    const agent: AgentSummary = {
      ...pressRelations,
      key: 'atlas',
      name: 'Atlas',
      registration,
      port: guestAddress.port,
      timezone: 'UTC',
      status: 'running',
      message: 'Ready',
    }
    const agents = {
      identity: () => undefined,
      requireOwner: () => {},
      list: async () => ({ agents: [agent], available: true, timezone: 'UTC' }),
      withAgent: async (_key: string, callback: (current: AgentSummary) => Promise<boolean>) => callback(agent),
      assignmentPort: async (key: string) => {
        if (key !== 'atlas') throw new Error('Unknown agent')
        return guestAddress.port
      },
      broker: {
        profile: async (_key: string, command?: OwnerCommand) => {
          if (command) {
            brokerReviews.push(command)
            if (command.action === 'review') pending = pending.filter((entry) => entry.id !== command.id)
          }
          return brokerReport()
        },
        prepare: () => undefined,
        beginWork: async () => async () => {},
      },
    } as unknown as AgentsHost

    const app = createTestHttpApp([path.join(root, 'time')], {
      agents,
      now: () => new ZonedDateTime({ date: replyDay.ymd, time: '10:24', timezone: 'UTC' }),
    })
    const server = serve({ fetch: app.fetch, hostname: '127.0.0.1', port: 0 })
    let browser
    try {
      const address = server.address()
      if (!address || typeof address === 'string') throw new Error('No app test address')
      const origin = 'http://127.0.0.1:' + address.port
      browser = await launchSharedBrowser()
      const page = await browser.newPage({ viewport: { width: 1200, height: 900 } })
      page.setDefaultTimeout(8000)
      const errors: string[] = []
      page.on('pageerror', (error) => errors.push(`pageerror: ${error.message}`))

      await page.goto(origin + '/needs-you')
      const row = (text: string) => page.locator('.sky-ny-row').filter({ hasText: text })
      const dialog = page.locator('.mantine-Modal-content')

      const invitation = row('Should I include the brushed finish?')
      await invitation.waitFor()
      assert({
        given: 'an approach hold and an agent working on an independent step with its question in the detail report',
        should: 'keep the hold first and link the actual question directly to the assignment',
        actual: [
          await page
            .locator('.sky-ny-group')
            .first()
            .getByRole('heading', { name: /Waiting on You/ })
            .isVisible(),
          await invitation.getByRole('link', { name: 'Answer' }).getAttribute('href'),
        ],
        expected: [true, '/agents/atlas/work/samples'],
      })
      await maybeScreenshot(page, 'agent-questions.png', { animations: 'disabled' })

      // 1. awaitingGoAhead: Request changes keeps approach on hold on Needs You until explicitly approved.
      await row('Launch plan').waitFor()
      await row('Launch plan').getByRole('button', { name: 'Review' }).click()
      await dialog.getByRole('button', { name: 'Approve approach', exact: true }).waitFor()
      const approachEffect = await dialog.locator('.sky-ny-effect').innerText()
      const inlineAnswerBoxes = await dialog.getByLabel('Your answer').count()
      await dialog.getByRole('button', { name: 'Request changes', exact: true }).click()
      const reviseEffect = await dialog.locator('.sky-ny-effect').innerText()
      await dialog.locator('textarea').fill('Start with the top three venues.')
      await dialog.getByRole('button', { name: 'Send back to Atlas', exact: true }).click()
      await dialog.waitFor({ state: 'hidden' })
      // The updated revision stays open on Needs You on hold until approved.
      await row('Launch plan').getByRole('button', { name: 'Review' }).waitFor()
      await row('Launch plan').getByRole('button', { name: 'Review' }).click()
      await dialog.getByText('Revised approach — Start with the top three venues.').waitFor()
      await dialog.getByRole('button', { name: 'Approve approach', exact: true }).click()
      await dialog.waitFor({ state: 'hidden' })
      const approvedLaunchSettled = await page.locator('.sky-ny-done').filter({ hasText: 'Launch plan' }).innerText()

      // The same requests, grouped by what the owner can do, on the agent's tab.
      await page.goto(origin + '/agents/atlas/needs-you')
      const requests = page.getByRole('region', { name: 'Needs You', exact: true })
      const badge = page.locator('.sky-agent-tabs .sky-agent-request-count')
      await requests.getByRole('heading', { name: /Questions/ }).waitFor()
      const progress = (text: string) => row(text).locator('[data-progress]').innerText()
      assert({
        given: 'a decision made globally and a mix of holds, optional input and finished work',
        should: 'show only outstanding requests and distinguish a single held action from a stalled assignment',
        actual: [
          await badge.innerText(),
          await requests.locator('h2').evaluateAll((rows) => rows.map((h) => h.innerText.split(/\s/)[0])),
          await row('Launch plan').count(),
          await progress('Press list'),
          await progress('“Catalog”'),
          await progress('jane@example.com'),
          await progress('Lamp options'),
          await progress('Which shade'),
          await progress('link expired'),
        ],
        expected: [
          '7',
          ['Approvals', 'Questions', 'Problems'],
          0,
          'Blocked',
          'Continuing',
          'Blocked',
          'Finished',
          'Continuing',
          'Blocked',
        ],
      })
      await maybeScreenshot(page, 'agent-requests-mixed.png', { animations: 'disabled', fullPage: true })
      await requests.getByText('Request History').click()
      await requests.getByText('The catalog now includes a finish chart.').waitFor()
      await requests.getByText(/Withdrawn · Work/).waitFor()
      await requests.getByText('Request History').click()
      // Tomorrow is reversible and never answers the question.
      await row('Press list').getByRole('button', { name: 'Review' }).click()
      await dialog.getByRole('button', { name: 'Tomorrow' }).click()
      await dialog.waitFor({ state: 'hidden' })
      await requests.getByText(/Set Aside/).click()
      await badge.filter({ hasText: /^6$/ }).waitFor()
      await requests.getByRole('button', { name: 'Bring back' }).click()
      await badge.filter({ hasText: /^7$/ }).waitFor()

      // 2. Approving a held approach here uses the same guarded action as the global list.
      await row('Press list').getByRole('button', { name: 'Review' }).click()
      await dialog.getByRole('button', { name: 'Approve approach', exact: true }).click()
      await dialog.waitFor({ state: 'hidden' })
      await badge.filter({ hasText: /^6$/ }).waitFor()
      await page.goto(origin + '/needs-you')
      await row('Lamp options').waitFor()
      assert({
        given: 'an approach approved on the agent tab',
        should: 'also clear it from global Needs You',
        actual: await row('Press list').count(),
        expected: 0,
      })

      // 3. review-state product photo table directs cleanly to Work's ProductReview.
      await row('Lamp options').getByRole('button', { name: 'Review' }).click()
      const reviewInWorkHref = await dialog
        .getByRole('link', { name: 'Review in Work', exact: true })
        .getAttribute('href')
      await page.keyboard.press('Escape')
      await dialog.waitFor({ state: 'hidden' })

      // 4. FolderDialog: approves pending folder modification via broker.
      await row('“Catalog”').getByRole('button', { name: 'Review' }).click()
      await dialog.getByText('Updated synthetic notes.').waitFor()
      await dialog.getByRole('button', { name: 'Approve once', exact: true }).click()
      await dialog.waitFor({ state: 'hidden' })
      await page.locator('.sky-ny-done').filter({ hasText: '“Catalog”' }).waitFor()

      // 5. SendDialog: approves pending outbound send via broker.
      await row('jane@example.com').getByRole('button', { name: 'Review' }).click()
      await dialog.getByText('Here is the synthetic quote.').waitFor()
      await dialog.getByRole('button', { name: 'Approve and send', exact: true }).click()
      await dialog.waitFor({ state: 'hidden' })
      await page.locator('.sky-ny-done').filter({ hasText: 'jane@example.com' }).waitFor()

      assert({
        given: 'Needs You dialogs for awaitingGoAhead, review product tables, folder changes, and outbound sends',
        should:
          'submit the exact guarded commands, keep revised approaches on hold until approved, link product reviews to Work, and leave no errors',
        actual: {
          approachEffect,
          inlineAnswerBoxes,
          reviseEffect,
          approvedLaunchSettled,
          reviewInWorkHref,
          assignmentCommands,
          brokerReviews,
          errors,
        },
        expected: {
          approachEffect: 'Starts work using this approach. Separate action approvals still apply.',
          inlineAnswerBoxes: 0,
          reviseEffect: 'Updates the proposed approach and keeps it on hold until you approve.',
          approvedLaunchSettled: 'You approved Atlas’s approach for “Launch plan”.\nOpen',
          reviewInWorkHref: '/agents/atlas/work/product-review-1',
          assignmentCommands: [
            { action: 'revise', id: 'approach-1', revision: rev1, feedback: 'Start with the top three venues.' },
            { action: 'approveApproach', id: 'approach-1', revision: 'a'.repeat(64) },
            { action: 'approveApproach', id: 'approach-2', revision: rev2 },
          ],
          brokerReviews: [
            { action: 'review', id: folderReqId, approve: true, registration },
            { action: 'review', id: sendReqId, approve: true, registration },
          ],
          errors: [],
        },
      })
    } finally {
      await browser?.close()
      if ('closeAllConnections' in server) server.closeAllConnections()
      await new Promise<void>((resolve) => server.close(() => resolve()))
      if ('closeAllConnections' in guestServer) guestServer.closeAllConnections()
      await new Promise<void>((resolve) => guestServer.close(() => resolve()))
      await rm(root, { recursive: true, force: true })
    }
  },
)

test(
  {
    name: 'Needs You moves a waiting message to Reminders or To-dos with Undo and opens Today',
    timeout: 60000,
  },
  async (t) => {
    const f = await replyFixture()
    const today = 'time/' + dayFile(replyDay)
    try {
      await runWysiwygE2e(
        t,
        {
          initialMarkdown:
            '---\nstarted: 08:00\ntz: UTC\n---\n\n## Professional Todos\n\n- Review Atlas\n\n## Reminders\n\n- Stretch at lunch\n',
          file: today,
          files: { 'people/Jane-Doe.md': '---\nname: Jane Doe\n---\n' },
          tempPrefix: 'needs-you-move-',
          day: true,
          store: true,
          people: true,
          now: new ZonedDateTime({ date: replyDay.ymd, time: '10:24', timezone: 'UTC' }),
          needsResponse: { ...f.host, refreshIfStale: () => {} },
          categorizeItem: async () => 'Personal',
          needsYou: {
            read: async (asks) =>
              asks.map(({ id }) =>
                id.endsWith('abc12')
                  ? {
                      kind: 'response',
                      line: '{from} asked about the launch brief',
                      people: [],
                      due: null,
                      answers: [],
                    }
                  : { kind: 'response', line: '{from} has two questions', people: [], due: null, answers: [] },
              ),
            find: async () => [],
          },
        },
        async ({ page, origin, file, errors }) => {
          page.setDefaultTimeout(8000)
          const row = (text: string) => page.locator('.sky-ny-row').filter({ hasText: text })
          const settled = page.locator('.sky-ny-done')
          const dialog = page.locator('.mantine-Modal-content')

          await page.goto(origin + '/needs-you')
          await row('launch brief').getByRole('button', { name: 'Reply', exact: true }).click()
          await dialog.getByRole('button', { name: 'Move to Reminders', exact: true }).click()
          await dialog.waitFor({ state: 'hidden' })
          const reminderSettled = settled.filter({ hasText: 'Moved Jane Doe to Reminders.' })
          await reminderSettled.waitFor()
          const fileAfterReminder = await readFile(file, 'utf8')

          // Undo brings Jane Doe back to Needs You and removes the reminder from Today.
          await reminderSettled.getByRole('button', { name: 'Undo', exact: true }).click()
          await row('launch brief').waitFor()
          const fileAfterUndo = await readFile(file, 'utf8')

          // Move Jane Doe to To-dos (Personal) and follow Open to Today.
          await row('launch brief').getByRole('button', { name: 'Reply', exact: true }).click()
          await dialog.getByRole('button', { name: 'Move to To-dos', exact: true }).click()
          await dialog.waitFor({ state: 'hidden' })
          const todoSettled = settled.filter({ hasText: 'Moved Jane Doe to Personal To-dos.' })
          await todoSettled.waitFor()
          const janeLinkHref = await todoSettled
            .getByRole('link', { name: 'Jane Doe', exact: true })
            .getAttribute('href')
          await todoSettled.getByRole('link', { name: 'Open', exact: true }).click()
          await page
            .locator('.sky-block', { has: page.locator('.sky-block-head', { hasText: 'To-dos' }) })
            .getByText('Reply to Jane Doe', { exact: false })
            .waitFor()
          const fileAfterTodo = await readFile(file, 'utf8')

          assert({
            given: 'moving a message from Needs You to Reminders, undoing, and moving to To-dos',
            should: 'write and undo the day file cleanly, link the sender and Today, and show the new To-do on Today',
            actual: {
              wroteReminder: fileAfterReminder.includes('Reply to Jane Doe'),
              undidReminder: !fileAfterUndo.includes('Reply to Jane Doe'),
              janeLinkHref,
              wrotePersonalTodo:
                fileAfterTodo.includes('## Personal Todos') && fileAfterTodo.includes('Reply to Jane Doe'),
              remainingWaiting: (await f.host.list()).items.map((i) => i.sender),
              errors,
            },
            expected: {
              wroteReminder: true,
              undidReminder: true,
              janeLinkHref: '/people/jane-doe',
              wrotePersonalTodo: true,
              remainingWaiting: ['Alex Chen'],
              errors: [],
            },
          })
        },
      )
    } finally {
      await f.dispose()
    }
  },
)
